// The models the device server runs, all on the processor of the machine it is hosted on.
//   sound events : Audio Spectrogram Transformer trained on AudioSet (same class names as YAMNet)
//   speech → text: Whisper base, multilingual
//   translation  : OPUS-MT, bridging through English
//   text → speech: MMS-TTS locally (research licence), or Google Cloud TTS with an API key
import os from 'node:os';
import { AutoModel, AutoModelForAudioFrameClassification, AutoProcessor, pipeline } from '@huggingface/transformers';

// Languages both Whisper (speech to text) and M2M100 (translation) know. Code -> Whisper's name.
// Javanese, Sundanese and Swahili are left out: both models list them, but M2M100's test
// translations into Javanese and Swahili came out wrong.
export const LANGUAGES = {
  en: 'english', id: 'indonesian', ms: 'malay', tl: 'tagalog',
  zh: 'chinese', ja: 'japanese', ko: 'korean', vi: 'vietnamese', th: 'thai',
  hi: 'hindi', bn: 'bengali', ur: 'urdu', ta: 'tamil', ar: 'arabic', fa: 'persian', he: 'hebrew', tr: 'turkish',
  es: 'spanish', fr: 'french', de: 'german', it: 'italian', pt: 'portuguese', nl: 'dutch',
  ru: 'russian', uk: 'ukrainian', pl: 'polish', cs: 'czech', ro: 'romanian', hu: 'hungarian', el: 'greek',
  sv: 'swedish', da: 'danish', no: 'norwegian', fi: 'finnish',
};

// Translation. OPUS-MT has one small model per language pair and exists for these nine
// (other pairs bridge through English); M2M100 is one model that translates directly
// between all of the languages above. AURA_MT: auto (OPUS-MT where it exists, M2M100 for
// everything else) | m2m100 (always) | opus (the nine only).
const OPUS_LANGUAGES = new Set(['en', 'id', 'es', 'fr', 'de', 'zh', 'ar', 'hi', 'vi']);
const MANY_MODEL = 'Xenova/m2m100_418M';
const MANY = '*';

export function mtMode() {
  const mode = (process.env.AURA_MT ?? 'auto').toLowerCase();
  return ['auto', 'm2m100', 'opus'].includes(mode) ? mode : 'auto';
}

/** Which languages a device may choose, given the translation setting. */
export function offeredLanguages() {
  if (mtMode() !== 'opus') return LANGUAGES;
  return Object.fromEntries(Object.entries(LANGUAGES).filter(([code]) => OPUS_LANGUAGES.has(code)));
}

// MMS-TTS voices that exist as ONNX ports. There is none for Indonesian or Chinese.
const LOCAL_VOICES = { en: 'eng', es: 'spa', fr: 'fra', de: 'deu', hi: 'hin', vi: 'vie', ar: 'ara' };
const GOOGLE_LOCALES = { en: 'en-US', id: 'id-ID', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', zh: 'cmn-CN', ar: 'ar-XA', hi: 'hi-IN', vi: 'vi-VN' };

// The 16-16 variant is about four times faster on a processor than the better-known 10-10
// one (measured: 0.27 s against 1.1 s per window) and caught the demo sounds more firmly.
const SOUND_MODEL = 'Xenova/ast-finetuned-audioset-16-16-0.442';
const SPEECH_MODEL = 'onnx-community/whisper-base';
// Who is speaking: pyannote finds where one voice stops and another starts (MIT), and
// WeSpeaker turns a stretch of speech into a voice fingerprint (CC BY 4.0).
const TURN_MODEL = 'onnx-community/pyannote-segmentation-3.0';
const VOICE_MODEL = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
const RATE = 16000;
const TURN_WINDOW = 10 * RATE; // the turn model looks at ten seconds at a time
const SAME_TURN_GAP = 1.0; // pauses shorter than this do not end a person's turn
const MIN_TURN = 0.3; // seconds; shorter blips are dropped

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
      // One thread each: these two are small, and extra thread pools in the same worker
      // slow speech recognition down while they wait.
      const small = { dtype: 'fp32', session_options: { intraOpNumThreads: 1 } };
      [this.speech, this.turnProcessor, this.turnModel, this.voiceProcessor, this.voiceModel] = await Promise.all([
        pipeline('automatic-speech-recognition', SPEECH_MODEL, { dtype: 'q8', session_options: LANGUAGE_THREADS }),
        AutoProcessor.from_pretrained(TURN_MODEL),
        AutoModelForAudioFrameClassification.from_pretrained(TURN_MODEL, small),
        AutoProcessor.from_pretrained(VOICE_MODEL),
        AutoModel.from_pretrained(VOICE_MODEL, small),
      ]);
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

  async fingerprint(audio) {
    const inputs = await this.voiceProcessor(audio);
    const output = await this.voiceModel(inputs);
    return Float32Array.from(Object.values(output)[0].data);
  }

  /** A voice fingerprint for a stretch of one person's speech (used to enrol the wearer). */
  embed(audio) {
    return this.speechQueue(() => this.fingerprint(audio));
  }

  /**
   * Splits a sentence-sized piece of audio into turns, one per stretch of one voice, and
   * fingerprints each: [{ start, end, overlap, voice }], times in seconds from its start.
   */
  analyse(audio) {
    return this.speechQueue(async () => {
      const started = performance.now();
      const turns = [];
      for (let offset = 0; offset < audio.length; offset += TURN_WINDOW) {
        const chunk = audio.subarray(offset, Math.min(audio.length, offset + TURN_WINDOW));
        if (chunk.length < RATE / 2) continue;
        const inputs = await this.turnProcessor(chunk);
        const { logits } = await this.turnModel(inputs);
        for (const piece of this.turnProcessor.post_process_speaker_diarization(logits, chunk.length)[0]) {
          if (piece.id === 0) continue; // nobody speaking
          const start = offset / RATE + piece.start;
          const end = offset / RATE + piece.end;
          const last = turns.at(-1);
          // Classes 1-3 are single voices (numbered per window); 4-6 are two at once.
          if (last && last.window === offset && last.voiceId === piece.id && start - last.end < SAME_TURN_GAP) last.end = end;
          else turns.push({ window: offset, voiceId: piece.id, start, end, overlap: piece.id > 3 });
        }
      }
      const result = [];
      for (const turn of turns) {
        if (turn.end - turn.start < MIN_TURN) continue;
        const voice = await this.fingerprint(audio.subarray(Math.round(turn.start * RATE), Math.round(turn.end * RATE)));
        result.push({ start: turn.start, end: turn.end, overlap: turn.overlap, voice });
      }
      if (process.env.AURA_DEBUG) this.log(`turns: ${Math.round(performance.now() - started)} ms for ${(audio.length / RATE).toFixed(1)} s, ${turns.map((t) => `${t.voiceId}:${t.start.toFixed(2)}-${t.end.toFixed(2)}`).join(' ')}`);
      return result;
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
      const model = pair === MANY ? MANY_MODEL : 'Xenova/opus-mt-' + pair;
      const loading = pipeline('translation', model, { dtype: 'q8', session_options: LANGUAGE_THREADS });
      this.translators.set(pair, loading);
      loading.catch(() => this.translators.delete(pair));
    }
    return this.translators.get(pair);
  }

  /** The models a sentence passes through, in order. */
  static pairs(source, target) {
    if (source === target) return [];
    const mode = mtMode();
    if (mode === 'm2m100' || (mode === 'auto' && !(OPUS_LANGUAGES.has(source) && OPUS_LANGUAGES.has(target)))) return [MANY];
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
          const out = pair === MANY ? await model(current, { src_lang: source, tgt_lang: target }) : await model(current);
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
