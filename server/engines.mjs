// The models the device server runs, all on the processor of the machine it is hosted on.
//   sound events : Audio Spectrogram Transformer trained on AudioSet (same class names as YAMNet)
//   speech → text: Whisper base, multilingual
//   translation  : OPUS-MT, bridging through English
//   text → speech: MMS-TTS locally (research licence), or Google Cloud TTS with an API key
import os from 'node:os';
import { pipeline } from '@huggingface/transformers';

export const LANGUAGES = {
  en: 'english',
  id: 'indonesian',
  es: 'spanish',
  fr: 'french',
  de: 'german',
  zh: 'chinese',
  ar: 'arabic',
  hi: 'hindi',
  vi: 'vietnamese',
};

// MMS-TTS voices that exist as ONNX ports. There is none for Indonesian or Chinese.
const LOCAL_VOICES = { en: 'eng', es: 'spa', fr: 'fra', de: 'deu', hi: 'hin', vi: 'vie', ar: 'ara' };
const GOOGLE_LOCALES = { en: 'en-US', id: 'id-ID', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', zh: 'cmn-CN', ar: 'ar-XA', hi: 'hi-IN', vi: 'vi-VN' };

// The 16-16 variant is about four times faster on a processor than the better-known 10-10
// one (measured: 0.27 s against 1.1 s per window) and caught the demo sounds more firmly.
const SOUND_MODEL = 'Xenova/ast-finetuned-audioset-16-16-0.442';
const SPEECH_MODEL = 'onnx-community/whisper-base';

// Alerts are the safety feature, so the language models never get the whole processor.
// The classifier gets up to four cores; text (speech recognition, translation) and voices
// share the rest equally. Each of the three groups runs on its own thread (see hub.mjs), so
// a caption never waits for the previous sentence to finish being spoken.
const CORES = os.availableParallelism();
const ALERT_THREADS = { intraOpNumThreads: Math.min(4, CORES) };
const LANGUAGE_THREADS = { intraOpNumThreads: Math.max(1, Math.floor((CORES - 4) / 2)) };
const NOT_SPEECH =/^\s*[\[(].*[\])]\s*$|^\s*(thank you\.?|thanks for watching\.?|you\.?|\.+)\s*$/i;

/** Runs jobs one at a time, so two devices never fight over the same model. */
function queue() {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}

/** `google` needs a key; without one the server falls back to the local voices. */
export function ttsMode() {
  const mode = process.env.AURA_TTS ?? 'local';
  return mode === 'google' && !process.env.GOOGLE_TTS_KEY ? 'local' : mode;
}

export function canSpeak(mode, language) {
  if (mode === 'google') return Boolean(GOOGLE_LOCALES[language]);
  if (mode === 'local') return Boolean(LOCAL_VOICES[language]);
  return false;
}

export class Engines {
  constructor({ log = console.log } = {}) {
    this.ttsMode = ttsMode();
    this.googleKey = process.env.GOOGLE_TTS_KEY;
    this.log = log;
    this.sound = null;
    this.speech = null;
    this.translators = new Map();
    this.voices = new Map();
    this.soundQueue = queue();
    this.speechQueue = queue();
  }

  /** `role`: "sound" (alert classifier), "language" (speech recognition) or "voice" (loads on demand). */
  async load(role) {
    const started = performance.now();
    if (role === 'sound') {
      this.sound = await pipeline('audio-classification', SOUND_MODEL, { dtype: 'q8', session_options: ALERT_THREADS });
      this.labels = this.sound.model.config.id2label;
    } else if (role === 'language') {
      this.speech = await pipeline('automatic-speech-recognition', SPEECH_MODEL, { dtype: 'q8', session_options: LANGUAGE_THREADS });
    }
    this.log(`${role} models ready in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }

  /** Class name → probability for a clip of 16 kHz audio. */
  classify(clip) {
    return this.soundQueue(async () => {
      const inputs = await this.sound.processor(clip);
      const { logits } = await this.sound.model(inputs);
      // AudioSet is multi-label: each class gets its own yes/no probability.
      const scores = new Map();
      for (let i = 0; i < logits.data.length; i++) {
        const p = 1 / (1 + Math.exp(-logits.data[i]));
        if (p > 0.05) scores.set(this.labels[i], p);
      }
      return scores;
    });
  }

  transcribe(audio, source) {
    return this.speechQueue(async () => {
      const started = performance.now();
      const result = await this.speech(audio, { language: LANGUAGES[source], task: 'transcribe' });
      const text = (result.text ?? '').trim();
      return { text: NOT_SPEECH.test(text) ? '' : text, ms: Math.round(performance.now() - started) };
    });
  }

  translator(pair) {
    if (!this.translators.has(pair)) {
      const loading = pipeline('translation', 'Xenova/opus-mt-' + pair, { dtype: 'q8', session_options: LANGUAGE_THREADS });
      this.translators.set(pair, loading);
      loading.catch(() => this.translators.delete(pair));
    }
    return this.translators.get(pair);
  }

  static pairs(source, target) {
    if (source === target) return [];
    if (source === 'en' || target === 'en') return [`${source}-${target}`];
    return [`${source}-en`, `en-${target}`];
  }

  /** Loads what a language pair needs, so the first sentence is not held up by a download. */
  async prepare(source, target) {
    await Promise.all(Engines.pairs(source, target).map((pair) => this.translator(pair)));
  }

  async prepareVoice(language) {
    if (this.ttsMode === 'local' && LOCAL_VOICES[language]) await this.voice(language);
  }

  translate(text, source, target) {
    return this.speechQueue(async () => {
      const started = performance.now();
      // One sentence at a time: given several at once, OPUS-MT sometimes drops one.
      const sentences = (text.match(/[^.!?。？！]+[.!?。？！]*/g) ?? [text]).map((s) => s.trim()).filter(Boolean);
      const done = [];
      for (let current of sentences) {
        for (const pair of Engines.pairs(source, target)) {
          const model = await this.translator(pair);
          const out = await model(current);
          current = out[0].translation_text;
        }
        done.push(current);
      }
      return { text: done.join(' '), ms: Math.round(performance.now() - started) };
    });
  }

  canSpeak(language) {
    return canSpeak(this.ttsMode, language);
  }

  voice(language) {
    if (!this.voices.has(language)) {
      const loading = pipeline('text-to-speech', 'Xenova/mms-tts-' + LOCAL_VOICES[language], { dtype: 'q8', session_options: LANGUAGE_THREADS });
      this.voices.set(language, loading);
      loading.catch(() => this.voices.delete(language));
    }
    return this.voices.get(language);
  }

  /** Returns { samples, sampleRate } or null when no voice is available for the language. */
  async speak(text, language) {
    if (!this.canSpeak(language)) return null;
    if (this.ttsMode === 'google') return this.speakGoogle(text, language);
    return this.speechQueue(async () => {
      const model = await this.voice(language);
      const out = await model(text);
      return { samples: out.audio, sampleRate: out.sampling_rate };
    });
  }

  async speakGoogle(text, language) {
    const response = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.googleKey },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: GOOGLE_LOCALES[language] },
        audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 16000 },
      }),
    });
    if (!response.ok) throw new Error('Google TTS answered ' + response.status);
    const { audioContent } = await response.json();
    const wav = Buffer.from(audioContent, 'base64');
    const pcm = wav.subarray(44); // LINEAR16 comes back as a WAV file
    const samples = new Float32Array(pcm.length >> 1);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    return { samples, sampleRate: 16000 };
  }
}
