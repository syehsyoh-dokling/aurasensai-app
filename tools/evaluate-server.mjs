// Checks the server's 16 kHz voice-cleaning path (what a device gets back with
// `enhance: true`) on the demo scenes: SI-SDR against the clean talker, before and after.
//
// Run from the project root, after `npm run demo-audio`:  node tools/evaluate-server.mjs
import { Denoiser, FRAME_16K, loadRnnoise, readWav } from '../server/audio.mjs';

function to16k(x) {
  const out = new Float32Array(Math.floor(x.length / 3));
  for (let i = 0; i < out.length; i++) out[i] = (x[i * 3] + x[i * 3 + 1] + x[i * 3 + 2]) / 3;
  return out;
}

function bestLag(ref, est, maxLag) {
  const n = Math.min(ref.length, est.length) - maxLag;
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = 0; lag <= maxLag; lag++) {
    let dot = 0;
    for (let i = 0; i < n; i++) dot += ref[i] * est[i + lag];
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

const rnnoise = await loadRnnoise();
const rows = [];
for (const scene of ['cafe', 'street', 'home']) {
  const mix = to16k(readWav(`public/demo/${scene}.wav`).samples);
  const speech = to16k(readWav(`tools/out/stems/${scene}_speech.wav`).samples);
  const denoiser = new Denoiser(rnnoise);
  const out = new Float32Array(mix.length);
  const frame = new Float32Array(FRAME_16K);
  const started = performance.now();
  for (let start = 0; start + FRAME_16K <= mix.length; start += FRAME_16K) {
    denoiser.process(mix.subarray(start, start + FRAME_16K), frame);
    out.set(frame, start);
  }
  const ms = performance.now() - started;
  denoiser.destroy();
  const lag = bestLag(speech, out, 600);
  const before = siSdr(speech, mix, 0);
  const after = siSdr(speech, out, lag);
  rows.push({
    scene,
    'delay (ms)': (lag / 16).toFixed(1),
    'SI-SDR before (dB)': before.toFixed(1),
    'SI-SDR after (dB)': after.toFixed(1),
    'improvement (dB)': (after - before).toFixed(1),
    'processor time per second of sound (ms)': (ms / (mix.length / 16000)).toFixed(1),
  });
}
console.table(rows);
