#!/usr/bin/env node
/**
 * Fetch the optional ADTOF drum-transcription model used by the beatmap
 * worker. The model is CC BY-NC-SA 4.0 (non-commercial); see
 * models/NOTICE-adtof.md. Without it the worker uses the pure-JS DSP
 * fallback, so this script is optional.
 *
 * Usage: node scripts/fetch-models.mjs [--force]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MODELS = path.join(ROOT, 'models');
const force = process.argv.includes('--force');
const BASE = 'https://huggingface.co/thebluescreen/adtof-drums-onnx/resolve/main';

const files = [
  ['adtof_frame_rnn.onnx', 'adtof_frame_rnn.onnx'],
  ['LICENSE', 'LICENSE-adtof.txt'],
  ['NOTICE.md', 'NOTICE-adtof.md'],
  ['https://huggingface.co/AEmotionStudio/basic-pitch-onnx-models/resolve/main/nmp.onnx', 'basic_pitch.onnx'],
  ['https://raw.githubusercontent.com/spotify/basic-pitch/main/LICENSE', 'LICENSE-basic-pitch.txt'],
];

await fs.mkdir(MODELS, { recursive: true });

for (const [remote, local] of files) {
  const target = path.join(MODELS, local);
  if (!force) {
    try {
      const stat = await fs.stat(target);
      if (stat.size > 0) {
        console.log(`[models] ${local} already present`);
        continue;
      }
    } catch {
      // Download it.
    }
  }

  console.log(`[models] fetching ${remote}`);
  const response = await fetch(remote.startsWith('http') ? remote : `${BASE}/${remote}`);
  if (!response.ok) throw new Error(`${remote}: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(target, buffer);
  console.log(`[models] wrote ${local} (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`);
}

console.log('[models] done');
