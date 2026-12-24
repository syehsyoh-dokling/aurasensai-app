// Scores the voice-cleaning engine on any folder of noisy recordings that has a matching
// folder of clean references (same file names, 16 kHz mono 16-bit WAV). Used to test on the
// Datathon@IndoML 2026 validation set (Vaani), which stays on Kaggle — see tools/kaggle/.
//
//   node tools/evaluate-pairs.mjs <noisy folder> <clean folder> <results.json>
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_GUARD, Denoiser, FRAME_16K, loadRnnoise } from '../server/audio.mjs';

const [noisyDir, cleanDir, outFile] = process.argv.slice(2);
if (!noisyDir || !cleanDir || !outFile) {
  console.error('usage: node tools/evaluate-pairs.mjs <noisy folder> <clean folder> <results.json>');
  process.exit(2);
}

/** Returns mono float samples, or null when the file is not 16 kHz mono 16-bit PCM. */
function readWav16k(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  let pos = 12;
  let ok = false;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      ok = buf.readUInt16LE(pos + 8) === 1 && buf.readUInt16LE(pos + 10) === 1 && buf.readUInt32LE(pos + 12) === 16000 && buf.readUInt16LE(pos + 22) === 16;
    }
    if (id === 'data') {
      if (!ok) return null;
      const n = Math.min(size, buf.length - pos - 8) >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(pos + 8 + i * 2) / 32768;
      return out;
    }
    pos += 8 + size + (size % 2);
  }
  return null;
}

function bestLag(ref, est, maxLag) {
  const n = Math.min(ref.length, est.length) - maxLag;
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = 0; lag <= maxLag; lag += 2) {
    let dot = 0;
    for (let i = 0; i < n; i += 2) dot += ref[i] * est[i + lag];
    if (dot > bestScore) [bestScore, best] = [dot, lag];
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
  if (refEnergy === 0) return NaN;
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

// AURA_GUARD=off scores the bare denoiser; AURA_GUARD=0.1,0.3 tries other guard settings.
const setting = process.env.AURA_GUARD;
const guard = setting === 'off' ? null : setting ? { low: Number(setting.split(',')[0]), high: Number(setting.split(',')[1]) } : DEFAULT_GUARD;

const rnnoise = await loadRnnoise();
const cleanFiles = new Map(fs.readdirSync(cleanDir).map((f) => [path.parse(f).name, f]));
const rows = [];
let skipped = 0;
let seconds = 0;
let busyMs = 0;

for (const file of fs.readdirSync(noisyDir).sort()) {
  const stem = path.parse(file).name;
  const cleanName = cleanFiles.get(stem);
  if (!cleanName || path.extname(file).toLowerCase() !== '.wav') {
    skipped++;
    continue;
  }
  const mix = readWav16k(path.join(noisyDir, file));
  const clean = readWav16k(path.join(cleanDir, cleanName));
  if (!mix || !clean || mix.length < 16000) {
    skipped++;
    continue;
  }
  const denoiser = new Denoiser(rnnoise, guard);
  const out = new Float32Array(mix.length);
  const frame = new Float32Array(FRAME_16K);
  let speechFrames = 0;
  let frames = 0;
  const started = performance.now();
  for (let start = 0; start + FRAME_16K <= mix.length; start += FRAME_16K) {
    if (denoiser.process(mix.subarray(start, start + FRAME_16K), frame) > 0.5) speechFrames++;
    frames++;
    out.set(frame, start);
  }
  busyMs += performance.now() - started;
  denoiser.destroy();
  seconds += mix.length / 16000;

  const before = siSdr(clean, mix, 0);
  const after = siSdr(clean, out, bestLag(clean, out, 600));
  if (Number.isNaN(before) || !Number.isFinite(after)) {
    skipped++;
    continue;
  }
  rows.push({ id: stem, seconds: +(mix.length / 16000).toFixed(2), before: Number.isFinite(before) ? +before.toFixed(2) : 99, after: +after.toFixed(2), speech: +(speechFrames / frames).toFixed(3) });
}

fs.writeFileSync(outFile, JSON.stringify({ clips: rows, skipped, seconds: Math.round(seconds), msPerSecond: +(busyMs / seconds).toFixed(1) }));
console.log(`scored ${rows.length} clips (${Math.round(seconds)} s of audio), skipped ${skipped}`);
