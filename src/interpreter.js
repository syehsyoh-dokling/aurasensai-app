// Captions and translation: cuts the voice layer into utterances, transcribes each one,
// translates it and, if asked, reads the translation aloud.
//
//   speech detected ─► utterance (pause-bounded) ─► Whisper ─► translator ─► captions ─► speech
//
// Every stage runs on the device. Translation uses the browser's built-in translator when
// it has one (Chrome on desktop) and a downloaded OPUS-MT model otherwise.

export const LANGUAGES = [
  { code: 'en', name: 'English', whisper: 'english' },
  { code: 'id', name: 'Indonesian', whisper: 'indonesian' },
  { code: 'es', name: 'Spanish', whisper: 'spanish' },
  { code: 'fr', name: 'French', whisper: 'french' },
  { code: 'de', name: 'German', whisper: 'german' },
  { code: 'zh', name: 'Chinese', whisper: 'chinese' },
  { code: 'ar', name: 'Arabic', whisper: 'arabic' },
  { code: 'hi', name: 'Hindi', whisper: 'hindi' },
  { code: 'vi', name: 'Vietnamese', whisper: 'vietnamese' },
];

const SAMPLE_RATE = 48000;
const PRE_ROLL = 0.4 * SAMPLE_RATE; // keep a little audio from before speech was detected
const END_SILENCE_MS = 650; // a pause this long ends the utterance
const MIN_SPEECH_MS = 350; // ignore shorter blips
const MAX_UTTERANCE = 12 * SAMPLE_RATE; // cut very long speech so captions keep up
const MAX_QUEUE = 3;

// 48 kHz -> 16 kHz: low-pass below 7.2 kHz with a windowed-sinc filter, keep every third sample.
const TAPS = (() => {
  const n = 63;
  const cutoff = 7200 / SAMPLE_RATE;
  const taps = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - (n - 1) / 2;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
    sum += taps[i];
  }
  return taps.map((t) => t / sum);
})();

export function to16k(input) {
  const half = (TAPS.length - 1) / 2;
  const out = new Float32Array(Math.floor(input.length / 3));
  for (let o = 0; o < out.length; o++) {
    const centre = o * 3;
    let acc = 0;
    for (let k = 0; k < TAPS.length; k++) {
      const idx = centre + k - half;
      if (idx >= 0 && idx < input.length) acc += input[idx] * TAPS[k];
    }
    out[o] = acc;
  }
  return out;
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);
}

// Whisper sometimes "hears" words in noise. These are its usual inventions.
const NOT_SPEECH = /^\s*[\[(].*[\])]\s*$|^\s*(thank you\.?|thanks for watching\.?|you\.?|\.+)\s*$/i;

export class Interpreter extends EventTarget {
  constructor() {
    super();
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = false;
    this.device = null;
    this.source = 'en';
    this.target = 'id';
    // The voice engine decides *when* someone is speaking, but Whisper is given the
    // untouched sound: on the demo scenes it made meaning-changing mistakes on the
    // cleaned-up voice layer ("the results weren't good") and none on the raw input.
    this.listenTo = 'raw'; // 'raw' = untouched input, 'voice' = cleaned-up voice layer
    this.muted = false; // true while a translation is being read aloud

    this.preRoll = [];
    this.preRollLength = 0;
    this.chunks = null;
    this.length = 0;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.queue = [];
    this.busy = false;

    this.chromeTranslator = null;
    this.translationEngine = null;
    this.translationKey = '';
  }

  call(message, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...message, id }, transfer);
    });
  }

  status(text, busy = false) {
    this.dispatchEvent(new CustomEvent('status', { detail: { text, busy } }));
  }

  async load() {
    if (this.ready) return;
    if (!this.worker) {
      this.worker = new Worker(new URL('./language-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
          const what = data.stage === 'speech' ? 'speech model' : 'translation model';
          this.status(`Downloading ${what}: ${Math.round(data.fraction * 100)}% of ${data.megabytes} MB (first time only)`, true);
          return;
        }
        const waiting = this.pending.get(data.id);
        if (!waiting) return;
        this.pending.delete(data.id);
        if (data.type === 'error') waiting.reject(new Error(data.message));
        else waiting.resolve(data);
      };
    }
    this.status('Loading speech model…', true);
    const { device } = await this.call({ type: 'load', allowGpu: !this.forceProcessor });
    this.device = device;
    this.ready = true;
    await this.prepareTranslation();
  }

  async setLanguages(source, target) {
    this.source = source;
    this.target = target;
    if (this.ready) await this.prepareTranslation();
  }

  /** The OPUS-MT models to chain for the current pair; English is the bridge language. */
  opusPairs() {
    const { source, target } = this;
    if (source === 'en' || target === 'en') return [`${source}-${target}`];
    return [`${source}-en`, `en-${target}`];
  }

  async prepareTranslation() {
    const { source, target } = this;
    const key = `${source}>${target}`;
    this.translationKey = key;
    this.chromeTranslator = null;
    this.translationEngine = null;

    if (source !== target) {
      if ('Translator' in self && !this.forceLocalTranslation) {
        // The built-in translator is used only if it proves itself quickly; anything
        // else (not supported, a stalled download, an error) falls back to OPUS-MT.
        try {
          const pair = { sourceLanguage: source, targetLanguage: target };
          const availability = await withTimeout(self.Translator.availability(pair), 3000);
          if (availability !== 'unavailable') {
            if (availability !== 'available') this.status('Fetching the browser language pack…', true);
            const translator = await withTimeout(self.Translator.create(pair), availability === 'available' ? 5000 : 20000);
            await withTimeout(translator.translate('hello'), 5000);
            if (this.translationKey !== key) return;
            this.chromeTranslator = translator;
            this.translationEngine = 'browser';
          }
        } catch (error) {
          console.warn('Built-in translator not usable here, using the downloaded model instead.', error);
        }
      }
      if (!this.translationEngine) {
        await this.call({ type: 'prepare-translation', pairs: this.opusPairs() });
        if (this.translationKey !== key) return;
        this.translationEngine = 'opus-mt';
      }
    }
    const speech = `Speech: Whisper (${this.device === 'webgpu' ? 'graphics chip' : 'processor'})`;
    const translation = source === target ? 'captions only' : `Translation: ${this.translationEngine === 'browser' ? 'built into this browser' : 'OPUS-MT'}`;
    this.status(`Ready, on this device. ${speech} · ${translation}`);
  }

  async translate(text) {
    // While the translation model is still downloading, show the original text only.
    if (this.source === this.target || !this.translationEngine) return null;
    if (this.chromeTranslator) return this.chromeTranslator.translate(text);
    return (await this.call({ type: 'translate', text, pairs: this.opusPairs() })).text;
  }

  reset() {
    this.preRoll = [];
    this.preRollLength = 0;
    this.chunks = null;
    this.queue = [];
  }

  /** One 40 ms block from the audio engine: { voice, raw, vad }. */
  push({ voice, raw, vad }) {
    if (!this.ready || this.muted) return;
    const block = this.listenTo === 'raw' ? raw : voice;
    const blockMs = (block.length / SAMPLE_RATE) * 1000;
    const speaking = vad > 0.6;

    if (!this.chunks) {
      this.preRoll.push(block);
      this.preRollLength += block.length;
      while (this.preRollLength - this.preRoll[0].length >= PRE_ROLL) this.preRollLength -= this.preRoll.shift().length;
      if (!speaking) return;
      this.chunks = this.preRoll;
      this.length = this.preRollLength;
      this.preRoll = [];
      this.preRollLength = 0;
      this.speechMs = blockMs;
      this.silenceMs = 0;
      return;
    }

    this.chunks.push(block);
    this.length += block.length;
    if (speaking) {
      this.speechMs += blockMs;
      this.silenceMs = 0;
    } else {
      this.silenceMs += blockMs;
    }
    if (this.silenceMs >= END_SILENCE_MS || this.length >= MAX_UTTERANCE) this.finishUtterance();
  }

  finishUtterance() {
    const { chunks, length, speechMs } = this;
    this.chunks = null;
    if (speechMs < MIN_SPEECH_MS) return;
    const audio = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    this.queue.push(to16k(audio));
    while (this.queue.length > MAX_QUEUE) this.queue.shift();
    this.drain();
  }

  async drain() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const audio = this.queue.shift();
      const seconds = audio.length / 16000;
      try {
        const language = LANGUAGES.find((l) => l.code === this.source).whisper;
        const { text, ms } = await this.call({ type: 'transcribe', audio, language }, [audio.buffer]);
        if (!text || NOT_SPEECH.test(text)) continue;
        const entry = { id: this.nextId++, original: text, translated: null, seconds, recogniseMs: ms };
        this.dispatchEvent(new CustomEvent('caption', { detail: entry }));
        const started = performance.now();
        const translated = await this.translate(text);
        if (translated) {
          entry.translated = translated;
          entry.translateMs = Math.round(performance.now() - started);
          this.dispatchEvent(new CustomEvent('caption', { detail: entry }));
        }
      } catch (error) {
        console.error(error);
        this.status(`Captions hit a problem: ${error.message}`);
      }
    }
    this.busy = false;
  }
}

/** Reads text aloud with the device's own voices. Free, instant, and works offline. */
export class Speaker extends EventTarget {
  voiceFor(language) {
    const voices = speechSynthesis.getVoices();
    return voices.find((v) => v.lang.toLowerCase().startsWith(language) && v.localService) ?? voices.find((v) => v.lang.toLowerCase().startsWith(language));
  }

  hasVoice(language) {
    return Boolean(this.voiceFor(language));
  }

  speak(text, language) {
    const voice = this.voiceFor(language);
    if (!voice) return false;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 1.05;
    utterance.onstart = () => this.dispatchEvent(new CustomEvent('speaking', { detail: true }));
    const done = () => {
      if (!speechSynthesis.speaking && !speechSynthesis.pending) this.dispatchEvent(new CustomEvent('speaking', { detail: false }));
    };
    utterance.onend = done;
    utterance.onerror = done;
    speechSynthesis.speak(utterance);
    return true;
  }

  stop() {
    speechSynthesis.cancel();
    this.dispatchEvent(new CustomEvent('speaking', { detail: false }));
  }
}
