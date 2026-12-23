// Speech recognition (Whisper) and, where the browser has no translator of its own,
// translation (OPUS-MT). Both run here, off the main thread, on the user's device.
import { pipeline } from '@huggingface/transformers';

const SPEECH_MODEL = 'onnx-community/whisper-base';

let device = 'wasm';
let recogniser = null;
const translators = new Map();

function progress(stage) {
  // Several files download at once; report the overall fraction.
  const files = new Map();
  return (event) => {
    if (event.status !== 'progress' || !event.total) return;
    files.set(event.file, [event.loaded, event.total]);
    let loaded = 0;
    let total = 0;
    for (const [l, t] of files.values()) {
      loaded += l;
      total += t;
    }
    self.postMessage({ type: 'progress', stage, fraction: loaded / total, megabytes: Math.round(total / 1e6) });
  };
}

// Whisper's encoder always works through a 30-second window, which is slow on a processor
// alone. Where there is a graphics chip the encoder runs on it (about 95 MB to download);
// the small text decoder stays on the processor. Without one, everything runs on the
// processor (77 MB), which works but lags behind the speaker.
async function loadRecogniser(allowGpu) {
  if (recogniser) return;
  const gpu = allowGpu && typeof navigator !== 'undefined' && navigator.gpu ? await navigator.gpu.requestAdapter() : null;
  device = gpu ? 'webgpu' : 'wasm';
  const halfFloats = gpu?.features.has('shader-f16');
  const options = (dev) => ({
    device: dev === 'webgpu' ? { encoder_model: 'webgpu', decoder_model_merged: 'wasm' } : 'wasm',
    dtype: dev === 'webgpu' ? { encoder_model: halfFloats ? 'fp16' : 'fp32', decoder_model_merged: 'q8' } : 'q8',
    progress_callback: progress('speech'),
  });
  try {
    recogniser = await pipeline('automatic-speech-recognition', SPEECH_MODEL, options(device));
  } catch (error) {
    if (device !== 'webgpu') throw error;
    device = 'wasm';
    recogniser = await pipeline('automatic-speech-recognition', SPEECH_MODEL, options(device));
  }
}

function loadTranslator(pair) {
  if (!translators.has(pair)) {
    const loading = pipeline('translation', 'Xenova/opus-mt-' + pair, { device: 'wasm', dtype: 'q8', progress_callback: progress('translation') });
    translators.set(pair, loading);
    loading.catch(() => translators.delete(pair));
  }
  return translators.get(pair);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      await loadRecogniser(data.allowGpu);
      self.postMessage({ type: 'ready', id: data.id, device });
    } else if (data.type === 'transcribe') {
      const started = performance.now();
      const output = await recogniser(data.audio, { language: data.language, task: 'transcribe' });
      self.postMessage({ type: 'result', id: data.id, text: output.text.trim(), ms: Math.round(performance.now() - started) });
    } else if (data.type === 'prepare-translation') {
      for (const pair of data.pairs) await loadTranslator(pair);
      self.postMessage({ type: 'result', id: data.id });
    } else if (data.type === 'translate') {
      let text = data.text;
      for (const pair of data.pairs) {
        const translator = await loadTranslator(pair);
        text = (await translator(text))[0].translation_text;
      }
      self.postMessage({ type: 'result', id: data.id, text });
    }
  } catch (error) {
    self.postMessage({ type: 'error', id: data.id, message: String(error?.message ?? error) });
  }
};
