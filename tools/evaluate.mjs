// Offline check of the voice-isolation engine on the demo scenes.
// For each scene it runs the same RNNoise build the app uses and reports how much
// closer the output is to the clean talker than the noisy mix was (SI-SDR, in dB).
// It also measures the engine's delay, which the audio worklet needs to line up
// the "voice" and "surroundings" layers.
//
// Run from the project root:  node tools/evaluate.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FRAME = 480;

function readWav(file) {
  const buf = fs.readFileSync(file);
  let pos = 12;
  let sampleRate = 0;
  while (pos < buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') sampleRate = buf.readUInt32LE(pos + 12);
    if (id === 'data') {
      const out = new Float32Array(size / 2);
      for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(pos + 8 + i * 2) / 32768;
      return { samples: out, sampleRate };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('no data chunk in ' + file);
}

async function loadRnnoise() {
  // The package ships an ES module with a .js extension, which Node only accepts as .mjs.
  const src = path.join(root, 'node_modules', '@jitsi', 'rnnoise-wasm', 'dist', 'rnnoise-sync.js');
  const copy = path.join(root, 'tools', 'out', 'rnnoise-sync.mjs');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(src, copy);
  const { default: create } = await import(pathToFileURL(copy).href);
  return create();
}

function denoise(mod, x) {
  const state = mod._rnnoise_create();
  const ptr = mod._malloc(FRAME * 4);
  const out = new Float32Array(x.length);
  const vad = [];
  for (let start = 0; start + FRAME <= x.length; start += FRAME) {
    const heap = mod.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + FRAME);
    for (let i = 0; i < FRAME; i++) heap[i] = x[start + i] * 32768;
    vad.push(mod._rnnoise_process_frame(state, ptr, ptr));
    const res = mod.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + FRAME);
    for (let i = 0; i < FRAME; i++) out[start + i] = res[i] / 32768;
  }
  mod._rnnoise_destroy(state);
  mod._free(ptr);
  return { out, vad };
}

function bestLag(ref, est, maxLag) {
  const n = Math.min(ref.length, est.length) - maxLag;
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = 0; lag <= maxLag; lag++) {
    let dot = 0;
    for (let i = 0; i < n; i += 3) dot += ref[i] * est[i + lag];
    if (dot > bestScore) {
      bestScore = dot;
      best = lag;
    }
  }
  return best;
}

function siSdr(ref, est, lag) {
  const n = Math.min(ref.length, est.length - lag);
  let dot = 0;
  let refEnergy = 0;
  for (let i = 0; i < n; i++) {
    dot += ref[i] * est[i + lag];
    refEnergy += ref[i] * ref[i];
  }
  const scale = dot / refEnergy;
  let target = 0;
  let noise = 0;
  for (let i = 0; i < n; i++) {
    const t = scale * ref[i];
    const e = est[i + lag] - t;
    target += t * t;
    noise += e * e;
  }
  return 10 * Math.log10(target / noise);
}

const mod = await loadRnnoise();
const rows = [];
for (const scene of ['cafe', 'street', 'home']) {
  const mix = readWav(path.join(root, 'public', 'demo', scene + '.wav')).samples;
  const speech = readWav(path.join(root, 'tools', 'out', 'stems', scene + '_speech.wav')).samples;
  const { out, vad } = denoise(mod, mix);
  const lag = bestLag(speech, out, 1500);
  const before = siSdr(speech, mix, 0);
  const after = siSdr(speech, out, lag);
  const speechFrames = vad.filter((p) => p > 0.5).length;
  rows.push({
    scene,
    'delay (samples)': lag,
    'SI-SDR before (dB)': before.toFixed(1),
    'SI-SDR after (dB)': after.toFixed(1),
    'improvement (dB)': (after - before).toFixed(1),
    'frames flagged as speech': `${speechFrames}/${vad.length}`,
  });
}
console.table(rows);
