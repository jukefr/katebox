#!/usr/bin/env node
/**
 * Offline audio analysis for Asteroid Beat.
 *
 * Usage: node scripts/beatmap-worker.mjs <audio-file> [--no-ml]
 *
 * Decodes the file to mono 44.1 kHz PCM with ffmpeg, then:
 *   1. runs the optional ADTOF ONNX drum-transcription model (kick, snare,
 *      toms, hi-hat, cymbals) when models/adtof_frame_rnn.onnx and the
 *      onnxruntime-node package are present;
 *   2. always runs a pure-JS spectral analysis for tempo, beats, downbeats,
 *      energy, onset density and song-section boundaries.
 *
 * The model is only used to improve drum classification. If it is missing
 * the worker still produces a full chart from the DSP pass, so deployments
 * without the model keep working.
 *
 * Prints a JSON beatmap on stdout. This runs in its own process so a long
 * track never blocks the room server.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLE_RATE = 44100;
const FRAME_SIZE = 2048;
const HOP_SIZE = 512;
const FPS = SAMPLE_RATE / HOP_SIZE;
const MAX_SECONDS = 720;
const MAX_BYTES = MAX_SECONDS * SAMPLE_RATE * 4;
const BIN_HZ = SAMPLE_RATE / FRAME_SIZE;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_MODEL = path.join(ROOT, 'models', 'adtof_frame_rnn.onnx');
const BASIC_PITCH_MODEL = path.join(ROOT, 'models', 'basic_pitch.onnx');
const BP_SAMPLE_RATE = 22050;
const BP_WINDOW = 43844;
const BP_HOP = 36164;
const BP_OVERLAP = 30;
const BP_FPS = BP_SAMPLE_RATE / 256;

const args = process.argv.slice(2);
const file = args.find((value) => !value.startsWith('--'));
const noMl = args.includes('--no-ml') || process.env.BEATMAP_NO_ML === '1';

if (!file) {
  console.error('Usage: node scripts/beatmap-worker.mjs <audio-file> [--no-ml]');
  process.exit(2);
}

// Spectral bands used for drum classification. These are deliberately
// generous: a kick's click reaches into the midrange, and a snare has both
// body and noise, so we classify by the strongest fraction, not a single bin.
const BANDS = [
  { name: 'sub', low: 20, high: 60 },
  { name: 'kick', low: 60, high: 150 },
  { name: 'low', low: 150, high: 500 },
  { name: 'mid', low: 500, high: 1500 },
  { name: 'snare', low: 1500, high: 5000 },
  { name: 'high', low: 5000, high: 12000 },
  { name: 'air', low: 12000, high: 20000 },
];

const BAND_INDEX = new Int8Array(FRAME_SIZE / 2).fill(-1);
for (let band = 0; band < BANDS.length; band += 1) {
  const { low, high } = BANDS[band];
  for (let bin = 1; bin < BAND_INDEX.length; bin += 1) {
    const hz = bin * BIN_HZ;
    if (hz >= low && hz < high) BAND_INDEX[bin] = band;
  }
}

// Coarser bands for the section/energy features.
const SECTION_BANDS = [
  { low: 20, high: 150 },
  { low: 150, high: 1500 },
  { low: 1500, high: 5000 },
  { low: 5000, high: 20000 },
];
const SECTION_BAND_INDEX = new Int8Array(FRAME_SIZE / 2).fill(-1);
for (let band = 0; band < SECTION_BANDS.length; band += 1) {
  const { low, high } = SECTION_BANDS[band];
  for (let bin = 1; bin < SECTION_BAND_INDEX.length; bin += 1) {
    const hz = bin * BIN_HZ;
    if (hz >= low && hz < high) SECTION_BAND_INDEX[bin] = band;
  }
}

function decodePcm(input, sampleRate = SAMPLE_RATE) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', input,
      '-vn',
      '-ac', '1',
      '-ar', String(sampleRate),
      '-f', 'f32le',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    const chunks = [];
    let bytes = 0;
    let stderr = '';
    const maxBytes = MAX_SECONDS * sampleRate * 4;

    ffmpeg.stdout.on('data', (chunk) => {
      if (bytes >= maxBytes) {
        ffmpeg.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
      bytes += chunk.length;
    });
    ffmpeg.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
        return;
      }
      const joined = Buffer.concat(chunks, Math.min(bytes, maxBytes));
      const usable = joined.byteLength - (joined.byteLength % 4);
      const aligned = new ArrayBuffer(usable);
      new Uint8Array(aligned).set(joined.subarray(0, usable));
      resolve(new Float32Array(aligned));
    });
  });
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(angle);
    const wlenIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j += 1) {
        const ar = re[i + j];
        const ai = im[i + j];
        const br = re[i + j + half] * wr - im[i + j + half] * wi;
        const bi = re[i + j + half] * wi + im[i + j + half] * wr;
        re[i + j] = ar + br;
        im[i + j] = ai + bi;
        re[i + j + half] = ar - br;
        im[i + j + half] = ai - bi;
        const nextWr = wr * wlenRe - wi * wlenIm;
        wi = wr * wlenIm + wi * wlenRe;
        wr = nextWr;
      }
    }
  }
}

function percentileRank(values) {
  const n = values.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const sorted = Float32Array.from(values).sort();
  const last = n - 1;
  for (let i = 0; i < n; i += 1) {
    const value = values[i];
    let low = 0;
    let high = n;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid] < value) low = mid + 1;
      else high = mid;
    }
    out[i] = low / Math.max(1, last);
  }
  return out;
}

function smoothSeries(values, radiusFrames) {
  const n = values.length;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) prefix[i + 1] = prefix[i] + values[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const from = Math.max(0, i - radiusFrames);
    const to = Math.min(n - 1, i + radiusFrames);
    out[i] = (prefix[to + 1] - prefix[from]) / (to - from + 1);
  }
  return out;
}

function smoothBand(raw, frameCount) {
  // Adaptive floor: subtract a slow local mean, then half-wave rectify.
  const radius = Math.max(3, Math.round(0.18 * SAMPLE_RATE / HOP_SIZE));
  const prefix = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i += 1) prefix[i + 1] = prefix[i] + raw[i];

  const out = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const from = Math.max(0, i - radius);
    const to = Math.min(frameCount - 1, i + radius);
    const floor = ((prefix[to + 1] - prefix[from]) / (to - from + 1)) * 1.15;
    out[i] = Math.max(0, raw[i] - floor);
  }

  // Smooth by three frames.
  const smooth = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const a = out[Math.max(0, i - 1)];
    const b = out[i];
    const c = out[Math.min(frameCount - 1, i + 1)];
    smooth[i] = (a + b * 2 + c) / 4;
  }

  let peak = 0;
  for (let i = 0; i < frameCount; i += 1) {
    if (smooth[i] > peak) peak = smooth[i];
  }
  if (peak > 0) {
    for (let i = 0; i < frameCount; i += 1) smooth[i] /= peak;
  }
  return smooth;
}

function buildEnergy(raw, frameCount) {
  // Percentile-rank the track's own loudness contour. That makes quiet
  // verses sit near 0 and drops/choruses near 1 regardless of mastering.
  const normalised = percentileRank(raw);

  const radius = Math.max(2, Math.round(0.4 * SAMPLE_RATE / HOP_SIZE));
  const prefix = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i += 1) prefix[i + 1] = prefix[i] + normalised[i];
  const out = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const from = Math.max(0, i - radius);
    const to = Math.min(frameCount - 1, i + radius);
    out[i] = (prefix[to + 1] - prefix[from]) / (to - from + 1);
  }
  return out;
}

function buildFeatures(pcm) {
  const window = new Float32Array(FRAME_SIZE);
  for (let i = 0; i < FRAME_SIZE; i += 1) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
  }

  const bins = FRAME_SIZE >> 1;
  const re = new Float32Array(FRAME_SIZE);
  const im = new Float32Array(FRAME_SIZE);
  let previous = new Float32Array(bins);
  let current = new Float32Array(bins);

  const frameCount = Math.max(0, Math.floor((pcm.length - FRAME_SIZE) / HOP_SIZE) + 1);
  const rawFull = new Float32Array(frameCount);
  const rawBands = BANDS.map(() => new Float32Array(frameCount));
  const rawBandEnergy = BANDS.map(() => new Float32Array(frameCount));
  const rawSection = SECTION_BANDS.map(() => new Float32Array(frameCount));
  const rawEnergy = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame += 1) {
    const offset = frame * HOP_SIZE;
    let sampleEnergy = 0;
    for (let i = 0; i < FRAME_SIZE; i += 1) {
      const sample = pcm[offset + i] || 0;
      sampleEnergy += sample * sample;
      re[i] = sample * window[i];
      im[i] = 0;
    }
    rawEnergy[frame] = Math.sqrt(sampleEnergy / FRAME_SIZE);
    fft(re, im);

    let flux = 0;
    for (let k = 1; k < bins; k += 1) {
      const linear = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const magnitude = Math.log1p(linear * 8);
      current[k] = magnitude;

      if (frame > 0) {
        const diff = magnitude - previous[k];
        if (diff > 0) {
          flux += diff;
          const band = BAND_INDEX[k];
          if (band >= 0) rawBands[band][frame] += diff;
        }
      }

      const energyBand = BAND_INDEX[k];
      if (energyBand >= 0) rawBandEnergy[energyBand][frame] += linear * linear;

      const sectionBand = SECTION_BAND_INDEX[k];
      if (sectionBand >= 0) rawSection[sectionBand][frame] += magnitude * magnitude;
    }
    rawFull[frame] = flux;

    const swap = previous;
    previous = current;
    current = swap;
  }

  const envelope = smoothBand(rawFull, frameCount);
  const bandEnvelopes = rawBands.map((raw) => smoothBand(raw, frameCount));
  const sectionPowers = rawSection.map((raw) => {
    // Log power, then rank the track against itself so quiet and loud
    // masters behave the same.
    const log = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i += 1) log[i] = Math.log1p(raw[i]);
    return percentileRank(smoothSeries(log, 8));
  });

  return {
    frameCount,
    envelope,
    bandEnvelopes,
    rawBands,
    rawBandEnergy,
    energy: buildEnergy(rawEnergy, frameCount),
    sectionPowers,
    low: bandEnvelopes[1],
    high: bandEnvelopes[5],
  };
}

function bandStrengths(features, frame) {
  const from = Math.max(0, frame - 2);
  const to = Math.min(features.frameCount - 1, frame + 2);
  const flux = features.rawBands.map((raw) => {
    let sum = 0;
    for (let i = from; i <= to; i += 1) sum += raw[i];
    return sum;
  });
  const energy = features.rawBandEnergy.map((raw) => {
    let sum = 0;
    for (let i = from; i <= to; i += 1) sum += raw[i];
    return sum;
  });
  return {
    flux,
    energy,
    fluxTotal: flux.reduce((sum, value) => sum + value, 0),
    energyTotal: energy.reduce((sum, value) => sum + value, 0),
  };
}

function classifyDrum(features, frame) {
  const { flux, energy, fluxTotal, energyTotal } = bandStrengths(features, frame);
  if (fluxTotal <= 0 && energyTotal <= 0) return { drumClass: 0, percussive: 0 };

  const share = (values, total) => values.map((value) => (total > 0 ? value / total : 0));
  const f = share(flux, fluxTotal);
  const e = share(energy, energyTotal);

  // Blend transient flux with absolute band energy. Flux catches the hit;
  // energy stops a broadband click from being called a hi-hat just because
  // its high-frequency derivative is large.
  const kickScore = (f[1] + f[2]) * 0.2 + (e[1] + e[2]) * 0.8;
  const snareScore = f[4] * 0.25 + e[4] * 0.75;
  const hatScore = (f[5] + f[6]) * 0.2 + (e[5] + e[6]) * 0.8;
  const bodyScore = (f[2] + f[3]) * 0.3 + (e[2] + e[3]) * 0.7;

  let drumClass = 0;
  if (hatScore > 0.3 && hatScore > kickScore * 1.08) drumClass = 3;
  else if (snareScore > 0.22 || (snareScore + bodyScore > 0.45 && kickScore < 0.3)) drumClass = 2;
  else if (kickScore > 0.4) drumClass = 1;
  else if (hatScore > 0.2) drumClass = 3;
  else if (bodyScore > 0.45) drumClass = 4;

  const percussive = Math.max(0, Math.min(1, (kickScore + snareScore + hatScore) * 0.8));
  return { drumClass, percussive };
}

function pickOnsets(features) {
  const { envelope, frameCount } = features;
  const minGapFrames = Math.max(1, Math.round(0.06 * FPS));
  const candidates = [];
  let sum = 0;
  let sumSq = 0;
  for (let i = 1; i < frameCount - 1; i += 1) {
    sum += envelope[i];
    sumSq += envelope[i] * envelope[i];
  }
  const n = Math.max(1, frameCount - 2);
  const mean = sum / n;
  const deviation = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const threshold = Math.max(0.04, mean + deviation * 0.55);

  for (let i = 1; i < frameCount - 1; i += 1) {
    const value = envelope[i];
    if (value < threshold) continue;
    if (value < envelope[i - 1] || value < envelope[i + 1]) continue;
    candidates.push({ frame: i, strength: value });
  }

  candidates.sort((a, b) => b.strength - a.strength);
  const kept = [];
  for (const candidate of candidates) {
    if (kept.some((other) => Math.abs(other.frame - candidate.frame) < minGapFrames)) continue;
    kept.push(candidate);
  }
  kept.sort((a, b) => a.frame - b.frame);

  return kept.map(({ frame, strength }) => {
    const { drumClass, percussive } = classifyDrum(features, frame);
    return [
      Number(((frame * HOP_SIZE + FRAME_SIZE / 2) / SAMPLE_RATE).toFixed(3)),
      Number(Math.min(1, strength).toFixed(3)),
      Number((features.bandEnvelopes[2][frame] || 0).toFixed(3)),
      Number((features.bandEnvelopes[5][frame] || 0).toFixed(3)),
      drumClass,
      Number(percussive.toFixed(3)),
    ];
  });
}

// ADTOF frame-RNN. The ONNX graph includes madmom-style log-filter
// spectrogram extraction, so it takes raw 44.1 kHz mono audio and emits
// 100 fps sigmoid activations for bass drum, snare, toms, hi-hat, cymbals.
const ADTOF_CLASSES = [
  { index: 0, code: 1, threshold: 0.22 }, // bass drum
  { index: 1, code: 2, threshold: 0.24 }, // snare
  { index: 2, code: 4, threshold: 0.32 }, // toms
  { index: 3, code: 3, threshold: 0.22 }, // hi-hat
  { index: 4, code: 5, threshold: 0.30 }, // cymbals / ride
];

async function runAdtof(pcm) {
  if (noMl) return null;
  if (!fs.existsSync(DEFAULT_MODEL)) return null;

  try {
    const ort = (await import('onnxruntime-node')).default;
    const session = await ort.InferenceSession.create(DEFAULT_MODEL, {
      executionProviders: ['cpu'],
      intraOpNumThreads: Math.max(1, Math.min(4, Number(process.env.BEATMAP_THREADS) || 2)),
    });
    const input = new ort.Tensor('float32', pcm, [1, pcm.length]);
    const feeds = { [session.inputNames[0]]: input };
    const result = await session.run(feeds);
    const output = result[session.outputNames[0]];
    return {
      data: output.data,
      frames: output.dims[1],
      classes: output.dims[2],
    };
  } catch (error) {
    console.error(`[beatmap] ADTOF unavailable, using DSP only: ${error.message}`);
    return null;
  }
}

function modelOnsets(model, features) {
  if (!model) return [];
  const { data, frames, classes } = model;
  const hits = [];

  for (const { index, code, threshold } of ADTOF_CLASSES) {
    if (index >= classes) continue;
    let last = -Infinity;
    for (let frame = 2; frame < frames - 2; frame += 1) {
      const value = data[frame * classes + index];
      if (value < threshold) continue;
      if (value < data[(frame - 1) * classes + index]
        || value < data[(frame + 1) * classes + index]
        || value < data[(frame - 2) * classes + index]
        || value < data[(frame + 2) * classes + index]) continue;

      const time = frame / 100;
      if (time - last < 0.04) continue;
      last = time;

      const featureFrame = Math.min(features.frameCount - 1, Math.max(0, Math.round(time * FPS)));
      hits.push({
        time,
        strength: Math.min(1, value),
        drumClass: code,
        low: features.bandEnvelopes[2][featureFrame] || 0,
        high: features.bandEnvelopes[5][featureFrame] || 0,
      });
    }
  }

  hits.sort((a, b) => a.time - b.time);

  // Collapse near-simultaneous drum hits into one note event. A kick and a
  // closed hat landing on the same frame should read as one accent, not two
  // stacked notes in the same lane.
  const merged = [];
  for (const hit of hits) {
    const previous = merged[merged.length - 1];
    if (previous && hit.time - previous.time < 0.025) {
      if (hit.strength > previous.strength) {
        previous.drumClass = hit.drumClass;
        previous.strength = hit.strength;
      }
      continue;
    }
    merged.push({ ...hit });
  }

  return merged.map((hit) => [
    Number(hit.time.toFixed(3)),
    Number(hit.strength.toFixed(3)),
    Number(hit.low.toFixed(3)),
    Number(hit.high.toFixed(3)),
    hit.drumClass,
    1,
  ]);
}

/**
 * Basic Pitch (Spotify, Apache-2.0) finds pitched notes in the full mix.
 * We only use its long notes as optional hold notes. The model is tiny
 * (230 KB) and processes ~70s of audio in a couple of seconds on CPU.
 */
async function runBasicPitch(file) {
  if (noMl || !fs.existsSync(BASIC_PITCH_MODEL)) return null;

  let audio;
  try {
    audio = await decodePcm(file, BP_SAMPLE_RATE);
  } catch (error) {
    console.error(`[beatmap] Basic Pitch decode failed: ${error.message}`);
    return null;
  }
  if (audio.length < BP_SAMPLE_RATE) return null;

  try {
    const ort = (await import('onnxruntime-node')).default;
    const session = await ort.InferenceSession.create(BASIC_PITCH_MODEL, {
      executionProviders: ['cpu'],
      intraOpNumThreads: Math.max(1, Math.min(4, Number(process.env.BEATMAP_THREADS) || 2)),
    });

    // Basic Pitch prepends half an overlap before windowing.
    const pad = Math.floor(BP_OVERLAP * 256 / 2);
    const source = new Float32Array(pad + audio.length);
    source.set(audio, pad);

    const starts = [];
    for (let offset = 0; offset < source.length; offset += BP_HOP) starts.push(offset);

    const noteBatches = [];
    const onsetBatches = [];
    const batchSize = 4;
    for (let index = 0; index < starts.length; index += batchSize) {
      const batch = starts.slice(index, index + batchSize);
      const data = new Float32Array(batch.length * BP_WINDOW);
      batch.forEach((start, row) => {
        for (let i = 0; i < BP_WINDOW; i += 1) {
          data[row * BP_WINDOW + i] = source[start + i] || 0;
        }
      });

      const result = await session.run({
        [session.inputNames[0]]: new ort.Tensor('float32', data, [batch.length, BP_WINDOW, 1]),
      });
      noteBatches.push(result['StatefulPartitionedCall:1']);
      onsetBatches.push(result['StatefulPartitionedCall:2']);
    }

    const unwrap = (tensors) => {
      const nOlap = Math.floor(BP_OVERLAP / 2);
      const parts = [];
      let total = 0;
      for (const tensor of tensors) {
        const [batch, frames, bins] = tensor.dims;
        const usable = frames - nOlap * 2;
        parts.push({ data: tensor.data, batch, frames, bins, usable });
        total += batch * usable;
      }
      const out = new Float32Array(total * 88);
      let cursor = 0;
      for (const part of parts) {
        for (let b = 0; b < part.batch; b += 1) {
          for (let f = nOlap; f < part.frames - nOlap; f += 1) {
            const from = (b * part.frames + f) * part.bins;
            out.set(part.data.subarray(from, from + 88), cursor * 88);
            cursor += 1;
          }
        }
      }
      const expected = Math.floor(audio.length / BP_HOP) * (172 - BP_OVERLAP);
      const frames = Math.min(cursor, expected);
      return { data: out.subarray(0, frames * 88), frames };
    };

    const note = unwrap(noteBatches);
    const onset = unwrap(onsetBatches);

    const notes = [];
    for (let pitch = 0; pitch < 88; pitch += 1) {
      let start = -1;
      let peak = 0;
      const push = (end) => {
        if (start < 0) return;
        const duration = (end - start) / BP_FPS;
        if (duration >= 0.3 && duration <= 2.5 && peak >= 0.28) {
          notes.push({
            start: start / BP_FPS,
            duration,
            midi: 21 + pitch,
            peak,
          });
        }
        start = -1;
        peak = 0;
      };

      for (let frame = 0; frame < note.frames; frame += 1) {
        const index = frame * 88 + pitch;
        const value = note.data[index] || 0;
        const onsetValue = onset.data[index] || 0;

        if (start < 0) {
          if (value >= 0.24 && onsetValue >= 0.4) {
            start = frame;
            peak = value;
          }
          continue;
        }

        if (value < 0.2) {
          push(frame);
        } else if (onsetValue >= 0.7 && frame - start > 2) {
          // A re-articulated note at the same pitch starts a new hold.
          push(frame);
          start = frame;
          peak = value;
        } else if (value > peak) {
          peak = value;
        }
      }
      push(note.frames);
    }

    return notes;
  } catch (error) {
    console.error(`[beatmap] Basic Pitch unavailable: ${error.message}`);
    return null;
  }
}

function sectionAtTime(sections, time) {
  for (const section of sections) {
    if (time >= section.start && time < section.end) return section;
  }
  return sections.length ? sections[sections.length - 1] : null;
}

function chooseHolds(notes, sections, duration) {
  if (!Array.isArray(notes) || notes.length === 0 || !sections.length) return [];
  const maxHolds = Math.max(2, Math.round(duration * 0.28));
  const candidates = notes
    .filter((note) => note.duration >= 0.38)
    .filter((note) => note.midi >= 28 && note.midi <= 86)
    .map((note) => {
      const section = sectionAtTime(sections, note.start);
      const label = section?.label || 'verse';
      if (label === 'break' || label === 'intro' || label === 'outro') return null;
      const boost = label === 'peak' ? 0.3 : label === 'groove' ? 0.15 : 0;
      return {
        ...note,
        label,
        score: note.peak * Math.min(1.8, note.duration) + boost,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);

  const selected = [];
  for (const note of candidates) {
    if (selected.length >= maxHolds) break;
    if (selected.some((other) => Math.abs(other.start - note.start) < 1.2)) continue;
    selected.push(note);
  }
  selected.sort((a, b) => a.start - b.start);
  return selected;
}

function mergeHolds(onsets, holds) {
  if (holds.length === 0) return onsets;
  let eligible = 0;
  for (const hold of holds) {
    let duration = Math.min(2.2, Math.max(0.45, hold.duration));
    // Turn some longer holds into zigzag slides. Give them enough time for a
    // thumb to follow a few short segments rather than a single snap.
    let slide = 0;
    if (duration >= 0.5) {
      slide = eligible % 2 === 0 ? 1 : -1;
      eligible += 1;
      duration = Math.min(2.5, Math.max(2.2, duration));
    }
    onsets.push([
      Number(hold.start.toFixed(3)),
      Number(Math.max(0.25, Math.min(1, hold.peak)).toFixed(3)),
      0,
      0,
      6,
      0.4,
      Number(duration.toFixed(3)),
      slide,
    ]);
  }
  onsets.sort((a, b) => a[0] - b[0]);
  return onsets;
}

function estimateTempo(envelope, frameCount, features) {
  if (frameCount < 200) return null;

  let mean = 0;
  for (let i = 0; i < frameCount; i += 1) mean += envelope[i];
  mean /= frameCount;

  const centered = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) centered[i] = envelope[i] - mean;

  const minLag = Math.max(4, Math.round((60 * SAMPLE_RATE) / (HOP_SIZE * 200)));
  const maxLag = Math.min(frameCount - 2, Math.round((60 * SAMPLE_RATE) / (HOP_SIZE * 55)));
  let bestLag = 0;
  let bestScore = 0;
  let energy = 0;
  for (let i = 0; i < frameCount; i += 1) energy += centered[i] * centered[i];
  if (energy <= 0) return null;

  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let score = 0;
    for (let i = lag; i < frameCount; i += 1) score += centered[i] * centered[i - lag];
    score /= frameCount - lag;
    scores[lag] = score;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (!bestLag) return null;
  if (bestScore / (energy / frameCount) < 0.08) return null;

  let refined = bestLag;
  const left = scores[bestLag - 1] || 0;
  const center = scores[bestLag];
  const right = scores[bestLag + 1] || 0;
  const denom = left - 2 * center + right;
  if (Math.abs(denom) > 1e-9) refined = bestLag + (0.5 * (left - right)) / denom;

  let bpm = (60 * SAMPLE_RATE) / (HOP_SIZE * refined);
  if (!Number.isFinite(bpm) || bpm < 55 || bpm > 205) return null;

  // Autocorrelation often locks onto the half-time pulse. If that lands
  // below a comfortable head-nod tempo, prefer the double-time reading.
  if (bpm < 72) {
    refined /= 2;
    bpm *= 2;
  }
  if (bpm > 190) {
    refined *= 2;
    bpm /= 2;
  }

  // Find the beat phase that lands on the most onset energy.
  const periodFrames = refined;
  let bestPhase = 0;
  let bestPhaseScore = -Infinity;
  const phaseSteps = Math.max(8, Math.round(periodFrames));
  for (let step = 0; step < phaseSteps; step += 1) {
    const phase = (step / phaseSteps) * periodFrames;
    let score = 0;
    for (let frame = phase; frame < frameCount - 1; frame += periodFrames) {
      const index = Math.round(frame);
      score += envelope[index] || 0;
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = phase;
    }
  }

  const beats = [];
  for (let frame = bestPhase; frame < frameCount - 1; frame += periodFrames) {
    let index = Math.round(frame);
    // Snap each beat to a nearby strong onset so the grid lines up with the
    // actual kit rather than a mathematically perfect (but drifting) grid.
    const radius = Math.max(2, Math.round(0.07 * FPS));
    let best = index;
    let bestValue = envelope[index] || 0;
    for (let d = -radius; d <= radius; d += 1) {
      const candidate = index + d;
      if (candidate < 0 || candidate >= frameCount) continue;
      if ((envelope[candidate] || 0) > bestValue) {
        bestValue = envelope[candidate];
        best = candidate;
      }
    }
    index = best;
    const time = ((index * HOP_SIZE) + FRAME_SIZE / 2) / SAMPLE_RATE;
    if (!beats.length || time - beats[beats.length - 1] > 0.08) {
      beats.push(Number(time.toFixed(3)));
    }
  }

  // Downbeats: the 4-beat phase with the strongest kick/low energy.
  let bestOffset = 0;
  let bestDownbeatScore = -Infinity;
  for (let offset = 0; offset < 4; offset += 1) {
    let score = 0;
    for (let i = offset; i < beats.length; i += 4) {
      const frame = Math.round((beats[i] * SAMPLE_RATE) / HOP_SIZE);
      for (let d = -2; d <= 2; d += 1) {
        score += lowBandAt(features, frame + d);
      }
    }
    if (score > bestDownbeatScore) {
      bestDownbeatScore = score;
      bestOffset = offset;
    }
  }
  const downbeats = beats.filter((_, index) => index % 4 === bestOffset);

  return {
    bpm: Number(bpm.toFixed(1)),
    phase: Number((bestPhase * HOP_SIZE / SAMPLE_RATE).toFixed(3)),
    beats,
    downbeats,
  };
}

function lowBandAt(features, frame) {
  if (!features) return 0;
  const index = Math.max(0, Math.min(features.frameCount - 1, frame));
  return features.bandEnvelopes[1][index] || 0;
}

function timelineFromSeries(series, frameCount, duration, step = 0.5) {
  const points = [];
  for (let time = 0; time <= duration + 1e-6; time += step) {
    const frame = Math.min(frameCount - 1, Math.max(0, Math.round((time * SAMPLE_RATE) / HOP_SIZE)));
    points.push([Number(time.toFixed(2)), Number((series[frame] || 0).toFixed(3))]);
  }
  if (points.length === 0) points.push([0, 0]);
  return points;
}

function buildDensityTimeline(onsets, duration, step = 0.5) {
  const times = onsets.map((onset) => onset[0]).sort((a, b) => a - b);
  const raw = [];
  let cursor = 0;
  for (let time = 0; time <= duration + 1e-6; time += step) {
    while (cursor < times.length && times[cursor] < time - 2) cursor += 1;
    let end = cursor;
    while (end < times.length && times[end] <= time + 2) end += 1;
    raw.push((end - cursor) / 4);
  }
  const ranked = percentileRank(raw);
  return raw.map((_, index) => [
    Number((index * step).toFixed(2)),
    Number(ranked[index].toFixed(3)),
  ]);
}

function sampleSeries(series, time, step = 0.5) {
  if (series.length === 0) return 0;
  if (time <= series[0][0]) return series[0][1];
  const last = series[series.length - 1];
  if (time >= last[0]) return last[1];
  const index = Math.min(series.length - 1, Math.max(0, Math.floor((time - series[0][0]) / step)));
  const a = series[index];
  const b = series[Math.min(series.length - 1, index + 1)];
  const span = b[0] - a[0];
  const blend = span > 0 ? (time - a[0]) / span : 0;
  return a[1] + (b[1] - a[1]) * blend;
}

function buildSections({ duration, energy, density, features, beats }) {
  const step = 0.5;
  const count = Math.max(2, Math.floor(duration / step) + 1);
  const rawFeatures = [];
  for (let i = 0; i < count; i += 1) {
    const time = i * step;
    const frame = Math.min(features.frameCount - 1, Math.max(0, Math.round((time * SAMPLE_RATE) / HOP_SIZE)));
    rawFeatures.push([
      sampleSeries(energy, time, step),
      sampleSeries(density, time, step),
      features.sectionPowers[0][frame] || 0,
      features.sectionPowers[1][frame] || 0,
      features.sectionPowers[2][frame] || 0,
      features.sectionPowers[3][frame] || 0,
    ]);
  }

  // Each dimension is already percentile-ranked by construction, so cosine
  // similarity is meaningful even when a track is uniformly loud.
  const norms = rawFeatures.map((vector) => Math.hypot(...vector) || 1);
  const similarity = new Float32Array(count * count);
  for (let i = 0; i < count; i += 1) {
    for (let j = i; j < count; j += 1) {
      const a = rawFeatures[i];
      const b = rawFeatures[j];
      let dot = 0;
      for (let k = 0; k < a.length; k += 1) dot += a[k] * b[k];
      const value = Math.max(0, dot / (norms[i] * norms[j]));
      similarity[i * count + j] = value;
      similarity[j * count + i] = value;
    }
  }

  // Foote checkerboard novelty: a section boundary is where the past and
  // future look different from each other but similar internally.
  const half = 8;
  const sigma = half / 2;
  const weights = [];
  for (let di = -half; di <= half; di += 1) {
    for (let dj = -half; dj <= half; dj += 1) {
      const sign = Math.sign(di * dj);
      if (!sign) continue;
      weights.push({
        di,
        dj,
        weight: sign * Math.exp(-(di * di + dj * dj) / (2 * sigma * sigma)),
      });
    }
  }

  const novelty = new Float32Array(count);
  for (let i = half; i < count - half; i += 1) {
    let sum = 0;
    let norm = 0;
    for (const { di, dj, weight } of weights) {
      sum += similarity[(i + di) * count + (i + dj)] * weight;
      norm += Math.abs(weight);
    }
    novelty[i] = norm > 0 ? sum / norm : 0;
  }

  let mean = 0;
  for (let i = 0; i < count; i += 1) mean += novelty[i];
  mean /= count;
  let variance = 0;
  for (let i = 0; i < count; i += 1) variance += (novelty[i] - mean) ** 2;
  variance /= count;
  const threshold = mean + Math.sqrt(variance) * 0.45;

  const peaks = [];
  for (let i = half; i < count - half; i += 1) {
    if (novelty[i] < threshold) continue;
    let isPeak = true;
    for (let d = -4; d <= 4; d += 1) {
      if (d !== 0 && novelty[i + d] > novelty[i]) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) peaks.push({ index: i, score: novelty[i] });
  }

  peaks.sort((a, b) => b.score - a.score);
  const kept = [];
  const minSteps = Math.round(8 / step);
  for (const peak of peaks) {
    if (kept.some((other) => Math.abs(other.index - peak.index) < minSteps)) continue;
    kept.push(peak);
    if (kept.length >= 12) break;
  }

  const boundaries = [0, ...kept.map((peak) => peak.index).sort((a, b) => a - b), count - 1];

  // Snap internal boundaries to the nearest beat so sections begin on a
  // musical phrase rather than in the middle of a bar.
  const snapped = boundaries.map((index, position) => {
    if (position === 0 || position === boundaries.length - 1) return index;
    const time = index * step;
    let best = time;
    let bestDistance = 1.5;
    for (const beat of beats) {
      const distance = Math.abs(beat - time);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = beat;
      }
    }
    return Math.max(0, Math.min(count - 1, Math.round(best / step)));
  });

  const unique = [...new Set(snapped)].sort((a, b) => a - b);
  const sections = [];
  for (let i = 0; i < unique.length - 1; i += 1) {
    const from = unique[i];
    const to = unique[i + 1];
    if (to <= from) continue;
    let level = 0;
    let densityValue = 0;
    for (let j = from; j < to; j += 1) {
      level += rawFeatures[j][0];
      densityValue += rawFeatures[j][1];
    }
    const span = to - from;
    level /= span;
    densityValue /= span;
    sections.push({
      start: Number((from * step).toFixed(2)),
      end: Number((to * step).toFixed(2)),
      level: Number(level.toFixed(3)),
      density: Number(densityValue.toFixed(3)),
      label: 'verse',
    });
  }

  if (sections.length === 0) {
    sections.push({
      start: 0,
      end: Number(duration.toFixed(2)),
      level: 0.5,
      density: 0.5,
      label: 'verse',
    });
  }

  // Label sections relative to this track, not to an absolute loudness
  // scale. A quiet song's chorus should still read as its peak section.
  const levels = sections.map((section) => section.level).sort((a, b) => a - b);
  const densities = sections.map((section) => section.density).sort((a, b) => a - b);
  const at = (values, fraction) => values[Math.min(values.length - 1, Math.max(0, Math.round(fraction * (values.length - 1))))];
  const levelHigh = at(levels, 0.7);
  const levelLow = at(levels, 0.28);
  const densityHigh = at(densities, 0.65);

  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i];
    const previous = sections[i - 1];
    if (i === 0 && section.level <= at(levels, 0.4)) section.label = 'intro';
    else if (i === sections.length - 1 && section.level <= at(levels, 0.4)) section.label = 'outro';
    else if (section.level >= levelHigh && section.density >= at(densities, 0.45)) section.label = 'peak';
    else if (section.density >= densityHigh && section.level >= at(levels, 0.3)) section.label = 'groove';
    else if (section.level <= levelLow) section.label = 'break';
    else if (previous && section.level - previous.level > 0.08) section.label = 'build';
  }

  return sections;
}

function intensityTimeline(energy, density, duration) {
  const points = [];
  for (let time = 0; time <= duration + 1e-6; time += 0.5) {
    const e = sampleSeries(energy, time);
    const d = sampleSeries(density, time);
    points.push([Number(time.toFixed(2)), Number((e * 0.65 + d * 0.35).toFixed(3))]);
  }
  return points;
}

try {
  const pcm = await decodePcm(file);
  const features = buildFeatures(pcm);

  const model = await runAdtof(pcm);
  const dspOnsets = pickOnsets(features);
  const modelHits = modelOnsets(model, features);
  // Prefer the model's drum transcription. If it is absent (or produces
  // nothing for an unusual track), fall back to the DSP detector.
  let onsets = modelHits.length > 0 ? modelHits : dspOnsets;
  const baseSource = modelHits.length > 0 ? 'adtof' : 'dsp';

  const tempo = estimateTempo(features.envelope, features.frameCount, features);
  const duration = Number((pcm.length / SAMPLE_RATE).toFixed(2));

  const energy = timelineFromSeries(features.energy, features.frameCount, duration);
  const density = buildDensityTimeline(onsets, duration);
  const intensity = intensityTimeline(energy, density, duration);
  const sections = buildSections({
    duration,
    energy,
    density,
    features,
    beats: tempo?.beats ?? [],
  });

  // Basic Pitch is optional and only supplies long pitched notes. They are
  // attached as hold events after the drum chart is already built, so the
  // normal rhythm mapping stays intact if it is unavailable.
  const pitchedNotes = await runBasicPitch(file);
  const holds = chooseHolds(pitchedNotes || [], sections, duration);
  if (holds.length > 0) onsets = mergeHolds(onsets, holds);

  process.stdout.write(JSON.stringify({
    version: 4,
    source: holds.length > 0 ? `${baseSource}+basicpitch` : baseSource,
    duration,
    bpm: tempo?.bpm ?? null,
    phase: tempo?.phase ?? null,
    beats: tempo?.beats ?? [],
    downbeats: tempo?.downbeats ?? [],
    onsets: onsets.slice(0, 9000),
    holds: holds.length,
    energy,
    density,
    intensity,
    sections,
  }));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
