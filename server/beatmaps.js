/**
 * On-demand beatmaps for Asteroid Beat.
 *
 * Downloads the current room track's audio with yt-dlp, decodes and
 * analyses it in a separate Node process, and caches the resulting
 * onsets on disk. If yt-dlp or ffmpeg is missing, callers get a clear
 * error and the client falls back to its estimated chart.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WORKER = path.join(ROOT, 'scripts', 'beatmap-worker.mjs');
const CACHE_DIR = path.join(ROOT, 'data', 'beatmaps');
const CACHE_VERSION = 9;
const MAX_CONCURRENT = 2;
const MAX_QUEUE = 6;
const FAILURE_TTL_MS = 15 * 60_000;

let active = 0;
const waiters = [];
const inflight = new Map();
const failures = new Map();
let tools = null;

function keyFor(item) {
  return `${item.provider}:${item.sourceId}`;
}

function cacheFile(key) {
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  return path.join(CACHE_DIR, `${hash}.json`);
}

function validChart(chart, key) {
  return chart
    && chart.version === CACHE_VERSION
    && chart.key === key
    && Number.isFinite(chart.duration)
    && chart.duration > 0
    && Array.isArray(chart.onsets)
    && chart.onsets.length > 0;
}

async function toolsAvailable() {
  if (tools !== null) return tools;
  try {
    await Promise.all([
      execFileAsync('yt-dlp', ['--version'], { timeout: 10_000 }),
      execFileAsync('ffmpeg', ['-version'], { timeout: 10_000 }),
    ]);
    tools = true;
  } catch {
    tools = false;
  }
  return tools;
}

async function acquireSlot() {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return;
  }
  if (waiters.length >= MAX_QUEUE) {
    throw new Error('The beatmap queue is full. Try again in a moment.');
  }
  await new Promise((resolve) => waiters.push(resolve));
  active += 1;
}

function releaseSlot() {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) next();
}

async function readCache(key) {
  try {
    const raw = await fs.readFile(cacheFile(key), 'utf8');
    const chart = JSON.parse(raw);
    return validChart(chart, key) ? chart : null;
  } catch {
    return null;
  }
}

async function writeCache(key, chart) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const target = cacheFile(key);
    const temp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(chart));
    await fs.rename(temp, target);
  } catch (error) {
    console.warn(`[beatmap] Could not cache ${key}: ${error.message}`);
  }
}

async function downloadAudio(item, directory) {
  const output = path.join(directory, 'audio.%(ext)s');
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--no-cache-dir',
    '--socket-timeout', '20',
    '--retries', '2',
    '--max-filesize', '64M',
    '-f', 'bestaudio/best',
    '-o', output,
  ];
  if (process.env.YTDLP_COOKIES) args.push('--cookies', process.env.YTDLP_COOKIES);
  if (process.env.YTDLP_PROXY) args.push('--proxy', process.env.YTDLP_PROXY);
  if (process.env.YTDLP_EXTRACTOR_ARGS) args.push('--extractor-args', process.env.YTDLP_EXTRACTOR_ARGS);
  args.push(item.sourceUrl);

  await execFileAsync('yt-dlp', args, {
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  });

  const files = await fs.readdir(directory);
  const audio = files.find((name) => name.startsWith('audio.'));
  if (!audio) throw new Error('yt-dlp did not produce an audio file');
  return path.join(directory, audio);
}

function parseTimeline(points, limit, digits) {
  if (!Array.isArray(points)) return [];
  return points
    .filter((point) => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
    .slice(0, limit)
    .map(([time, level]) => [
      Number(time.toFixed(digits)),
      Number(Math.max(0, Math.min(1, level)).toFixed(3)),
    ]);
}

async function analyse(item, key) {
  if (!(await toolsAvailable())) {
    throw new Error('Beat analysis needs yt-dlp and ffmpeg on the server');
  }

  const startedAt = Date.now();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'katebox-beat-'));
  try {
    const audio = await downloadAudio(item, directory);
    const { stdout } = await execFileAsync(process.execPath, [WORKER, audio], {
      timeout: 180_000,
      maxBuffer: 32 * 1024 * 1024,
    });

    const result = JSON.parse(stdout);
    if (!Number.isFinite(result.duration) || !Array.isArray(result.onsets) || result.onsets.length === 0) {
      throw new Error('The analyser found no usable beat data');
    }

    const onsets = result.onsets
      .filter((onset) => Array.isArray(onset) && Number.isFinite(onset[0]) && Number.isFinite(onset[1]))
      .slice(0, 8000)
      .map(([time, strength, low, high, drumClass, percussive, duration, slide]) => [
        Number(time.toFixed(3)),
        Number(strength.toFixed(3)),
        Number(Math.max(0, Math.min(1, Number(low) || 0)).toFixed(3)),
        Number(Math.max(0, Math.min(1, Number(high) || 0)).toFixed(3)),
        Math.max(0, Math.min(6, Math.round(Number(drumClass) || 0))),
        Number(Math.max(0, Math.min(1, Number(percussive) || 0)).toFixed(3)),
        Number(Math.max(0, Math.min(2.5, Number(duration) || 0)).toFixed(3)),
        Math.sign(Number(slide) || 0),
      ]);

    const energy = parseTimeline(result.energy, 4000, 2);
    const density = parseTimeline(result.density, 4000, 2);
    const intensity = parseTimeline(result.intensity, 4000, 2);

    const beats = Array.isArray(result.beats)
      ? result.beats
          .filter((time) => Number.isFinite(time))
          .slice(0, 5000)
          .map((time) => Number(time.toFixed(3)))
      : [];

    const downbeats = Array.isArray(result.downbeats)
      ? result.downbeats
          .filter((time) => Number.isFinite(time))
          .slice(0, 2000)
          .map((time) => Number(time.toFixed(3)))
      : [];

    const sections = Array.isArray(result.sections)
      ? result.sections
          .filter((section) => section && Number.isFinite(section.start) && Number.isFinite(section.end))
          .slice(0, 32)
          .map((section) => ({
            start: Number(section.start.toFixed(2)),
            end: Number(section.end.toFixed(2)),
            level: Number(Math.max(0, Math.min(1, Number(section.level) || 0)).toFixed(3)),
            density: Number(Math.max(0, Math.min(1, Number(section.density) || 0)).toFixed(3)),
            label: typeof section.label === 'string' ? section.label.slice(0, 16) : 'verse',
          }))
      : [];

    const chart = {
      version: CACHE_VERSION,
      key,
      title: item.title || 'Untitled',
      provider: item.provider,
      duration: Number(result.duration.toFixed(2)),
      bpm: Number.isFinite(result.bpm) ? Number(result.bpm.toFixed(1)) : null,
      source: typeof result.source === 'string' ? result.source.slice(0, 32) : 'dsp',
      onsets,
      beats,
      downbeats,
      energy,
      density,
      intensity,
      sections,
      cachedAt: Date.now(),
    };

    await writeCache(key, chart);
    failures.delete(key);
    console.log(`[beatmap] mapped ${key} (${onsets.length} hits, ${chart.bpm || '?'} BPM) in ${Date.now() - startedAt}ms`);
    return chart;
  } catch (error) {
    failures.set(key, {
      until: Date.now() + FAILURE_TTL_MS,
      message: String(error.message || 'Could not map this track'),
    });
    throw error;
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export async function beatmapForItem(item) {
  if (!item || !item.sourceUrl) {
    throw new Error('That track cannot be mapped');
  }
  if (item.provider !== 'soundcloud') {
    throw new Error('Mapped charts are currently SoundCloud-only');
  }

  const key = keyFor(item);
  const cached = await readCache(key);
  if (cached) return cached;

  const failed = failures.get(key);
  if (failed && failed.until > Date.now()) throw new Error(failed.message);
  if (failed) failures.delete(key);

  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    await acquireSlot();
    try {
      const fresh = await readCache(key);
      if (fresh) return fresh;
      return await analyse(item, key);
    } finally {
      releaseSlot();
    }
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

export function beatmapErrorMessage(error) {
  const text = String(error?.message || 'Could not map this track');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const line = lines.reverse().find((entry) => /error|sign in|unavailable|timed out/i.test(entry)) || text;
  return line.replace(/^ERROR:\s*/i, '').slice(0, 240);
}
