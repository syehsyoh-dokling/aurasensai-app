// Runs on the audio thread. Splits the incoming sound into two time-aligned layers:
//   output 0  "voice"         what the neural denoiser keeps
//   output 1  "surroundings"  everything it removed (input minus voice)
// Adding the two back together reproduces the original sound exactly, so the app can
// rebalance them freely: turn the surroundings down, or let them back in for an alarm.
import createRNNWasmModuleSync from '@jitsi/rnnoise-wasm/dist/rnnoise-sync.js';

const FRAME = 480; // RNNoise works on 10 ms frames at 48 kHz
const ENGINE_DELAY = 960; // measured with tools/evaluate.mjs: output lags input by 20 ms
const FIFO_SIZE = 4096;
const TAP_SIZE = 12000; // 250 ms of raw input handed to the sound classifier
const METER_FRAMES = 4; // report levels every 40 ms

class AuraProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mod = createRNNWasmModuleSync();
    this.state = this.mod._rnnoise_create();
    this.ptr = this.mod._malloc(FRAME * 4);

    this.frame = new Float32Array(FRAME);
    this.frameFill = 0;

    // Raw input history, long enough to look back by the engine delay.
    this.history = new Float32Array(ENGINE_DELAY + FRAME);

    this.voiceFifo = new Float32Array(FIFO_SIZE);
    this.ambientFifo = new Float32Array(FIFO_SIZE);
    this.readPos = 0;
    // 128-sample render blocks do not divide evenly into 480-sample frames; one block of
    // headroom keeps the output from ever running dry.
    this.writePos = 128;
    this.available = 128;
    this.primed = false;

    this.tap = new Float32Array(TAP_SIZE);
    this.tapFill = 0;

    this.meterFrames = 0;
    this.sumRaw = 0;
    this.sumVoice = 0;
    this.sumAmbient = 0;
    this.maxVad = 0;

    // When captions are on, the voice layer (and the matching raw input) is also handed
    // to the main thread for speech recognition.
    this.feed = false;
    this.feedVoice = new Float32Array(FRAME * METER_FRAMES);
    this.feedRaw = new Float32Array(FRAME * METER_FRAMES);
    this.port.onmessage = (event) => {
      if (event.data.type === 'feed') this.feed = event.data.on;
    };
  }

  processFrame() {
    const { mod, ptr, frame, history } = this;
    const base = ptr >> 2;
    let heap = mod.HEAPF32;
    for (let i = 0; i < FRAME; i++) heap[base + i] = frame[i] * 32768;
    const vad = mod._rnnoise_process_frame(this.state, ptr, ptr);
    heap = mod.HEAPF32; // the heap view is replaced if the WASM memory ever grows

    // history holds [older ENGINE_DELAY samples | this frame]; the denoised sample at
    // index i lines up with the raw sample ENGINE_DELAY earlier, i.e. history[i].
    history.copyWithin(0, FRAME);
    history.set(frame, ENGINE_DELAY);

    let w = this.writePos;
    const feedOffset = this.meterFrames * FRAME;
    for (let i = 0; i < FRAME; i++) {
      const voice = heap[base + i] / 32768;
      const raw = history[i];
      const ambient = raw - voice;
      this.voiceFifo[w] = voice;
      this.ambientFifo[w] = ambient;
      this.feedVoice[feedOffset + i] = voice;
      this.feedRaw[feedOffset + i] = raw;
      w = (w + 1) % FIFO_SIZE;
      this.sumRaw += raw * raw;
      this.sumVoice += voice * voice;
      this.sumAmbient += ambient * ambient;
    }
    this.writePos = w;
    this.available += FRAME;
    if (vad > this.maxVad) this.maxVad = vad;

    if (++this.meterFrames === METER_FRAMES) {
      const n = FRAME * METER_FRAMES;
      this.port.postMessage({
        type: 'meter',
        vad: this.maxVad,
        raw: Math.sqrt(this.sumRaw / n),
        voice: Math.sqrt(this.sumVoice / n),
        ambient: Math.sqrt(this.sumAmbient / n),
      });
      if (this.feed) {
        const voice = this.feedVoice.slice();
        const raw = this.feedRaw.slice();
        this.port.postMessage({ type: 'speech', voice, raw, vad: this.maxVad }, [voice.buffer, raw.buffer]);
      }
      this.meterFrames = 0;
      this.sumRaw = this.sumVoice = this.sumAmbient = 0;
      this.maxVad = 0;
    }
  }

  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    const voiceOut = outputs[0][0];
    const ambientOut = outputs[1][0];
    const blockSize = voiceOut.length;

    for (let i = 0; i < blockSize; i++) {
      const sample = input ? input[i] : 0;
      this.frame[this.frameFill++] = sample;
      if (this.frameFill === FRAME) {
        this.processFrame();
        this.frameFill = 0;
        this.primed = true;
      }
      this.tap[this.tapFill++] = sample;
      if (this.tapFill === TAP_SIZE) {
        const chunk = this.tap;
        this.port.postMessage({ type: 'tap', samples: chunk }, [chunk.buffer]);
        this.tap = new Float32Array(TAP_SIZE);
        this.tapFill = 0;
      }
    }

    if (this.primed && this.available >= blockSize) {
      let r = this.readPos;
      for (let i = 0; i < blockSize; i++) {
        voiceOut[i] = this.voiceFifo[r];
        ambientOut[i] = this.ambientFifo[r];
        r = (r + 1) % FIFO_SIZE;
      }
      this.readPos = r;
      this.available -= blockSize;
    }
    return true;
  }
}

registerProcessor('aura-processor', AuraProcessor);
