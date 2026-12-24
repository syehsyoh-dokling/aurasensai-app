// Audio helpers for the device server. Devices send 16 kHz mono PCM16; RNNoise wants
// 48 kHz, so each 10 ms frame is taken up to 48 kHz and back with a small low-pass filter.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const DEVICE_RATE = 16000;
export const FRAME_16K = 160; // 10 ms
const FRAME_48K = 480;
const TAPS = 48;

// Windowed-sinc low-pass at 7.2 kHz for a 48 kHz stream.
const LOWPASS = (() => {
  const h = new Float32Array(TAPS);
  const fc = 7200 / 48000;
  let sum = 0;
  for (let n = 0; n < TAPS; n++) {
    const m = n - (TAPS - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (TAPS - 1));
    h[n] = sinc * window;
    sum += h[n];
  }
  for (let n = 0; n < TAPS; n++) h[n] /= sum;
  return h;
})();

/** Streaming FIR at 48 kHz that keeps its history between frames. */
class Fir {
  constructor() {
    this.history = new Float32Array(TAPS - 1);
    this.work = new Float32Array(TAPS - 1 + FRAME_48K);
  }

  /** Filters `input` (480 samples) and writes every `step`-th output sample to `out`. */
  run(input, out, step, gain) {
    const work = this.work;
    work.set(this.history, 0);
    work.set(input, TAPS - 1);
    for (let i = 0, o = 0; i < FRAME_48K; i += step, o++) {
      let acc = 0;
      for (let k = 0; k < TAPS; k++) acc += LOWPASS[k] * work[i + k];
      out[o] = acc * gain;
    }
    this.history.set(work.subarray(FRAME_48K));
  }
}

let rnnoiseModule = null;

export async function loadRnnoise() {
  if (rnnoiseModule) return rnnoiseModule;
  // The package ships an ES module with a .js extension, which Node only accepts as .mjs.
  const require = createRequire(import.meta.url);
  const src = path.join(path.dirname(require.resolve('@jitsi/rnnoise-wasm/package.json')), 'dist', 'rnnoise-sync.js');
  const copy = path.join(os.tmpdir(), 'aurasensai-rnnoise-sync.mjs');
  fs.copyFileSync(src, copy);
  const { default: create } = await import(pathToFileURL(copy).href);
  rnnoiseModule = create();
  return rnnoiseModule;
}

/** One RNNoise instance for one device. Feed it 160-sample frames at 16 kHz. */
export class Denoiser {
  constructor(mod) {
    this.mod = mod;
    this.state = mod._rnnoise_create();
    this.ptr = mod._malloc(FRAME_48K * 4);
    this.up = new Fir();
    this.down = new Fir();
    this.stuffed = new Float32Array(FRAME_48K);
    this.wide = new Float32Array(FRAME_48K);
    this.cleanWide = new Float32Array(FRAME_48K);
  }

  /** Returns the speech probability and writes the cleaned frame into `out` (160 samples). */
  process(frame, out) {
    const { mod, ptr } = this;
    this.stuffed.fill(0);
    for (let i = 0; i < FRAME_16K; i++) this.stuffed[i * 3] = frame[i];
    this.up.run(this.stuffed, this.wide, 1, 3);
    let heap = mod.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + FRAME_48K);
    for (let i = 0; i < FRAME_48K; i++) heap[i] = this.wide[i] * 32768;
    const vad = mod._rnnoise_process_frame(this.state, ptr, ptr);
    heap = mod.HEAPF32.subarray(ptr >> 2, (ptr >> 2) + FRAME_48K);
    for (let i = 0; i < FRAME_48K; i++) this.cleanWide[i] = heap[i] / 32768;
    this.down.run(this.cleanWide, out, 3, 1);
    return vad;
  }

  destroy() {
    this.mod._rnnoise_destroy(this.state);
    this.mod._free(this.ptr);
  }
}

export function pcm16ToFloat(buffer) {
  const n = buffer.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buffer.readInt16LE(i * 2) / 32768;
  return out;
}

export function floatToPcm16(samples) {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return out;
}

/** Linear resampling, good enough for synthesised speech going to a small speaker. */
export function resample(samples, from, to) {
  if (from === to) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  const ratio = from / to;
  for (let i = 0; i < n; i++) {
    const pos = i * ratio;
    const a = Math.floor(pos);
    const b = Math.min(samples.length - 1, a + 1);
    out[i] = samples[a] + (samples[b] - samples[a]) * (pos - a);
  }
  return out;
}

export function readWav(file) {
  const buf = fs.readFileSync(file);
  let pos = 12;
  let sampleRate = 0;
  while (pos < buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') sampleRate = buf.readUInt32LE(pos + 12);
    if (id === 'data') return { samples: pcm16ToFloat(buf.subarray(pos + 8, pos + 8 + size)), sampleRate };
    pos += 8 + size + (size % 2);
  }
  throw new Error('no data chunk in ' + file);
}

export function writeWav(file, samples, sampleRate) {
  const data = floatToPcm16(samples);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}
