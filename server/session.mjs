// One connected device. Audio comes in as 16 kHz PCM16; out go alerts, captions,
// translated speech and, if asked for, the cleaned-up voice.
import { ALERTS, DEFAULT_ENABLED } from '../src/sounds.js';
import { scoreAlerts } from '../src/alert-scoring.js';
import { Denoiser, DEVICE_RATE, FRAME_16K, floatToPcm16, pcm16ToFloat, resample } from './audio.mjs';
import { LANGUAGES } from './engines.mjs';

// Downstream binary frames start with one byte saying what they carry.
export const TAG_CLEAN = 0x01; // live audio with the background removed
export const TAG_SPEECH = 0x02; // synthesised speech (a translated sentence)

const FRAMES_PER_SECOND = DEVICE_RATE / FRAME_16K;
const PRE_ROLL = 0.4 * FRAMES_PER_SECOND; // keep this much before speech starts
const END_SILENCE = 0.65 * FRAMES_PER_SECOND; // a pause this long ends the sentence
const MIN_SPEECH = 0.35 * FRAMES_PER_SECOND;
const MAX_SENTENCE = 12 * FRAMES_PER_SECOND;
const MAX_WAITING = 3; // sentences queued for recognition before the oldest is dropped

const SOUND_WINDOW = 3 * DEVICE_RATE; // classify the last three seconds…
const SOUND_HOP = FRAMES_PER_SECOND; // …once a second
const SOUND_MIN = 2 * DEVICE_RATE;
const HOLD_MS = 2500;
const REFIRE_MS = 8000;
const INSTANT = 0.55;
const SPEECH_CHUNK = 1600 * 2; // 100 ms of PCM16 per downstream frame

export class Session {
  constructor({ id, send, sendBinary, engines, rnnoise, log }) {
    Object.assign(this, { id, send, sendBinary, engines, log });
    this.denoiser = new Denoiser(rnnoise);
    this.leftover = Buffer.alloc(0);
    this.clean = new Float32Array(FRAME_16K);
    this.cleanBatch = [];
    this.config = { source: 'en', target: 'id', captions: true, speak: true, enhance: false, alerts: DEFAULT_ENABLED };

    this.preRoll = [];
    this.loudest = 0;
    this.sentence = null;
    this.waiting = [];
    this.working = false;
    this.speaking = Promise.resolve();
    this.nextCaption = 1;

    this.ring = new Float32Array(SOUND_WINDOW);
    this.ringFilled = 0;
    this.sinceClassify = 0;
    this.classifying = false;
    this.alertState = new Map(ALERTS.map((a) => [a.id, { hits: [], lastHeard: 0, lastFired: -Infinity }]));
    this.closed = false;
  }

  async configure(message) {
    const next = { ...this.config };
    if (message.source in LANGUAGES) next.source = message.source;
    if (message.target in LANGUAGES) next.target = message.target;
    for (const key of ['captions', 'speak', 'enhance']) if (typeof message[key] === 'boolean') next[key] = message[key];
    if (Array.isArray(message.alerts)) next.alerts = message.alerts.filter((id) => this.alertState.has(id));
    this.config = next;
    const voice = next.speak && this.engines.canSpeak(next.target);
    if (next.captions) await this.engines.prepare(next.source, next.target, voice);
    this.send({ type: 'ready', session: this.id, sampleRate: DEVICE_RATE, ...next, voice });
  }

  /** Raw bytes from the device, any length. */
  pushAudio(bytes) {
    let data = this.leftover.length ? Buffer.concat([this.leftover, bytes]) : bytes;
    const frameBytes = FRAME_16K * 2;
    let offset = 0;
    for (; offset + frameBytes <= data.length; offset += frameBytes) {
      this.frame(pcm16ToFloat(data.subarray(offset, offset + frameBytes)));
    }
    this.leftover = Buffer.from(data.subarray(offset));
  }

  frame(raw) {
    const vad = this.denoiser.process(raw, this.clean);
    if (this.config.enhance) {
      this.cleanBatch.push(floatToPcm16(this.clean));
      if (this.cleanBatch.length === 4) {
        this.sendBinary(Buffer.concat([Buffer.from([TAG_CLEAN]), ...this.cleanBatch]));
        this.cleanBatch = [];
      }
    }
    this.listenForSounds(raw);
    if (this.config.captions) this.segment(raw, vad > 0.5 && this.isForeground());
  }

  /**
   * In a busy room the speech detector also fires on the chatter of other tables. The
   * person talking to the wearer is the loudest voice, so only frames within about 14 dB
   * of the recent loudest speech count; quieter voices are treated as background.
   */
  isForeground() {
    let energy = 0;
    for (let i = 0; i < FRAME_16K; i++) energy += this.clean[i] * this.clean[i];
    const level = Math.sqrt(energy / FRAME_16K);
    this.loudest = Math.max(level, this.loudest * 0.9995); // halves in about 14 s
    return level > this.loudest * 0.2;
  }

  // ----- sounds that matter -----

  listenForSounds(raw) {
    this.ring.copyWithin(0, FRAME_16K);
    this.ring.set(raw, SOUND_WINDOW - FRAME_16K);
    this.ringFilled = Math.min(SOUND_WINDOW, this.ringFilled + FRAME_16K);
    if (++this.sinceClassify < SOUND_HOP || this.ringFilled < SOUND_MIN || this.classifying) return;
    if (!this.config.alerts.length) return;
    this.sinceClassify = 0;
    this.classifying = true;
    const clip = this.ring.slice(SOUND_WINDOW - this.ringFilled);
    const asked = performance.now();
    this.engines
      .classify(clip)
      .then((scores) => {
        if (process.env.AURA_DEBUG) {
          const groups = [...scoreAlerts(scores)].filter(([, s]) => s > 0.1).map(([id, s]) => `${id} ${s.toFixed(2)}`);
          this.log(`device ${this.id}: sounds checked in ${Math.round(performance.now() - asked)} ms ${groups.join(', ')}`);
        }
        this.judge(scores);
      })
      .catch((error) => this.log(`sound classifier: ${error.message}`))
      .finally(() => (this.classifying = false));
  }

  judge(scores) {
    if (this.closed) return;
    const groups = scoreAlerts(scores);
    const now = performance.now();
    for (const alert of ALERTS) {
      const state = this.alertState.get(alert.id);
      const score = groups.get(alert.id);
      const hit = score >= alert.threshold;
      state.hits.push(hit);
      if (state.hits.length > 3) state.hits.shift();
      if (hit) state.lastHeard = now;
      const confirmed = hit && (score >= INSTANT || state.hits.filter(Boolean).length >= 2);
      if (confirmed && this.config.alerts.includes(alert.id) && now - state.lastFired > REFIRE_MS) {
        state.lastFired = now;
        this.send({ type: 'alert', id: alert.id, name: alert.name, urgent: alert.urgent, score: Number(score.toFixed(2)) });
      }
    }
  }

  // ----- sentences -----

  segment(raw, speaking) {
    if (!this.sentence) {
      this.preRoll.push(raw);
      if (this.preRoll.length > PRE_ROLL) this.preRoll.shift();
      if (!speaking) return;
      this.sentence = { frames: this.preRoll, speech: 0, silence: 0 };
      this.preRoll = [];
    } else {
      this.sentence.frames.push(raw);
    }
    const s = this.sentence;
    if (speaking) {
      s.speech++;
      s.silence = 0;
    } else {
      s.silence++;
    }
    if (s.silence < END_SILENCE && s.frames.length < MAX_SENTENCE) return;
    this.sentence = null;
    if (s.speech < MIN_SPEECH) return;
    const audio = new Float32Array(s.frames.length * FRAME_16K);
    s.frames.forEach((f, i) => audio.set(f, i * FRAME_16K));
    // The talker stopped END_SILENCE ago (unless the sentence was cut at its maximum length).
    const ended = performance.now() - (s.silence / FRAMES_PER_SECOND) * 1000;
    this.waiting.push({ audio, ended });
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    this.work();
  }

  async work() {
    if (this.working) return;
    this.working = true;
    try {
      while (this.waiting.length && !this.closed) {
        const { audio, ended } = this.waiting.shift();
        const { source, target, speak } = this.config;
        const heard = await this.engines.transcribe(audio, source);
        if (!heard.text || this.closed) continue;
        const id = this.nextCaption++;
        const caption = { type: 'caption', id, text: heard.text, source, target, seconds: Number((audio.length / DEVICE_RATE).toFixed(1)), sttMs: heard.ms };
        if (source !== target) {
          const translated = await this.engines.translate(heard.text, source, target);
          caption.translation = translated.text;
          caption.mtMs = translated.ms;
        }
        // lagMs: how long after the talker stopped the device gets this message.
        caption.lagMs = Math.round(performance.now() - ended);
        this.send(caption);
        // Speech is made on the side, so the next sentence's text does not wait for it.
        if (speak && source !== target) {
          this.speaking = this.speaking
            .then(() => this.say(id, caption.translation, target, ended))
            .catch((error) => this.log(`speech: ${error.message}`));
        }
      }
    } catch (error) {
      this.log(`captions: ${error.message}`);
      this.send({ type: 'error', message: 'Captions failed: ' + error.message });
    } finally {
      this.working = false;
    }
  }

  async say(id, text, language, ended) {
    // Synthesising takes about as long as the speech itself, so a long caption is spoken
    // one sentence at a time: the wearer hears the first sentence while the next is made.
    const parts = text.match(/[^.!?。？！]+[.!?。？！]*/g) ?? [text];
    let begun = false;
    for (const part of parts) {
      if (!part.trim()) continue;
      const started = performance.now();
      const voice = await this.engines.speak(part.trim(), language);
      if (!voice || this.closed) return;
      const pcm = floatToPcm16(resample(voice.samples, voice.sampleRate, DEVICE_RATE));
      this.send({ type: begun ? 'speech-part' : 'speech', id, sampleRate: DEVICE_RATE, samples: pcm.length / 2, ttsMs: Math.round(performance.now() - started), lagMs: Math.round(performance.now() - ended) });
      begun = true;
      for (let offset = 0; offset < pcm.length; offset += SPEECH_CHUNK) {
        this.sendBinary(Buffer.concat([Buffer.from([TAG_SPEECH]), pcm.subarray(offset, offset + SPEECH_CHUNK)]));
      }
    }
    if (begun) this.send({ type: 'speech-end', id });
  }

  close() {
    this.closed = true;
    this.waiting = [];
    this.denoiser.destroy();
  }
}
