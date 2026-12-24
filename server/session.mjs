// One connected device. Audio comes in as 16 kHz PCM16; out go alerts, captions,
// translated speech and, if asked for, the cleaned-up voice.
import { ALERTS, DEFAULT_ENABLED } from '../src/sounds.js';
import { scoreAlerts } from '../src/alert-scoring.js';
import { Denoiser, DEVICE_RATE, FRAME_16K, floatToPcm16, pcm16ToFloat, resample } from './audio.mjs';
import { offeredLanguages } from './engines.mjs';
import { Conversation, decodeVoice, encodeVoice } from './conversation.mjs';
import { summarise } from './summary.mjs';
import { cleanWatchList, findWatched } from './watch.mjs';

const MAX_LOG = 600; // lines kept per conversation

// Downstream binary frames start with one byte saying what they carry.
export const TAG_CLEAN = 0x01; // live audio with the background removed
export const TAG_SPEECH = 0x02; // synthesised speech (a translated sentence)

const FRAMES_PER_SECOND = DEVICE_RATE / FRAME_16K;
const PRE_ROLL = 0.4 * FRAMES_PER_SECOND; // keep this much before speech starts
const END_SILENCE = 0.65 * FRAMES_PER_SECOND; // a pause this long ends the sentence
const MIN_SPEECH = 0.2 * FRAMES_PER_SECOND; // short enough for a one-word reply; the turn model drops what is not a voice
const MAX_SENTENCE = 12 * FRAMES_PER_SECOND;
const TURN_PADDING = 0.15; // seconds kept either side of a turn, so words are not clipped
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
    this.config = { source: 'en', target: 'id', captions: true, speak: true, enhance: false, alerts: DEFAULT_ENABLED, watch: [] };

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

    this.conversation = null; // made at the first hello
    this.frames = 0; // 10 ms frames received: the conversation's clock
    this.gapEnergy = 0;
    this.gapFrames = 0;
    this.enrolment = null;
    this.log_ = []; // captions, the wearer's turns and alerts, in order
  }

  async configure(message) {
    if (!this.conversation) {
      this.conversation = new Conversation(message.account ?? message.device);
      // A device that enrolled the wearer before can send the fingerprint back instead of enrolling again.
      if (message.voiceprint) this.conversation.self = decodeVoice(message.voiceprint);
    }
    const next = { ...this.config };
    const offered = offeredLanguages();
    if (message.source in offered) next.source = message.source;
    if (message.target in offered) next.target = message.target;
    for (const key of ['captions', 'speak', 'enhance']) if (typeof message[key] === 'boolean') next[key] = message[key];
    if (Array.isArray(message.alerts)) next.alerts = message.alerts.filter((id) => this.alertState.has(id));
    if (Array.isArray(message.watch)) next.watch = cleanWatchList(message.watch);
    this.config = next;
    const voice = next.speak && this.engines.canSpeak(next.target);
    if (next.captions) await this.engines.prepare(next.source, next.target, voice);
    this.send({ type: 'ready', session: this.id, conversation: this.conversation.id, sampleRate: DEVICE_RATE, ...next, voice, ownVoiceKnown: Boolean(this.conversation.self) });
  }

  /** Keeps what happened, for the summary and the transcript. Oldest lines go first when it is full. */
  note(line) {
    this.log_.push(line);
    if (this.log_.length > MAX_LOG) this.log_.shift();
  }

  /** The device asked for the after-conversation note. */
  async summary() {
    const started = performance.now();
    const result = await summarise(this.log_, this.config.target);
    if (!result) return this.send({ type: 'error', message: 'Summaries are switched off on this server.' });
    this.send({ type: 'summary', conversation: this.conversation.id, ...result, ms: Math.round(performance.now() - started) });
  }

  /** The device asked for everything that was captioned, to save it. */
  transcript() {
    this.send({ type: 'transcript', conversation: this.conversation.id, lines: this.log_ });
  }

  /** The wearer is about to speak alone for a few seconds, so their voice can be learned. */
  enroll(message) {
    const seconds = Math.max(3, Math.min(15, Number(message.seconds) || 6));
    this.enrolment = { frames: [], need: seconds * FRAMES_PER_SECOND };
  }

  async finishEnrolment() {
    const { frames } = this.enrolment;
    this.enrolment = null;
    const audio = new Float32Array(frames.length * FRAME_16K);
    frames.forEach((f, i) => audio.set(f, i * FRAME_16K));
    try {
      const voice = await this.engines.embed(audio);
      this.conversation.self = voice;
      // The fingerprint goes back to the device; the server keeps it only for this conversation.
      this.send({ type: 'enrolled', conversation: this.conversation.id, seconds: Number((audio.length / DEVICE_RATE).toFixed(1)), voiceprint: encodeVoice(voice) });
    } catch (error) {
      this.send({ type: 'error', message: 'Could not learn the voice: ' + error.message });
    }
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
    this.frames++;
    this.listenForSounds(raw);
    // The level between words is the steady background. Once a second, see if one has settled in.
    if (vad < 0.3) {
      let energy = 0;
      for (let i = 0; i < raw.length; i++) energy += raw[i] * raw[i];
      this.gapEnergy += energy / raw.length;
      this.gapFrames++;
    }
    if (this.frames % FRAMES_PER_SECOND === 0) {
      const level = this.gapFrames >= 20 ? 10 * Math.log10(this.gapEnergy / this.gapFrames + 1e-12) : null;
      this.gapEnergy = 0;
      this.gapFrames = 0;
      const sound = this.conversation.background(level);
      if (sound) this.send({ type: 'sound', conversation: this.conversation.id, ...sound, ref: this.conversation.ref(sound.label), at: this.seconds(), play: false });
    }
    if (this.enrolment) {
      // Only frames with speech in them go into the wearer's voice sample.
      if (vad > 0.5) this.enrolment.frames.push(raw);
      if (--this.enrolment.need <= 0) this.finishEnrolment();
      return;
    }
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
    // Name every non-speech source (N = comes and goes, B = stays). They are reported so the
    // device can log them, and marked as not for the wearer's ears.
    for (const sound of this.conversation.hear(scores, now)) {
      this.send({ type: 'sound', conversation: this.conversation.id, ...sound, ref: this.conversation.ref(sound.label), at: this.seconds(), play: false });
    }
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
        const tag = { conversation: this.conversation.id, name: alert.name, score: Number(score.toFixed(2)), at: this.seconds() };
        const { label, fresh } = this.conversation.confirm(alert.name, now);
        if (fresh) this.send({ type: 'sound', ...tag, label, kind: 'noise', ref: this.conversation.ref(label), play: false });
        this.send({ type: 'alert', ...tag, id: alert.id, urgent: alert.urgent, sound: label });
        this.note({ kind: 'alert', at: tag.at, name: alert.name });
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
    const at = (this.frames - s.frames.length) / FRAMES_PER_SECOND; // where in the conversation it began
    this.waiting.push({ audio, ended, at });
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    this.work();
  }

  /** Seconds since the conversation started. */
  seconds() {
    return Number((this.frames / FRAMES_PER_SECOND).toFixed(1));
  }

  /**
   * Splits a piece of audio into turns and says whose each one is. Neighbouring turns by
   * the same person are joined, so one sentence stays one caption.
   */
  async whoSpoke(audio) {
    // No turns means the turn model heard no voice in it (a horn, a bang): nothing to caption.
    const turns = await this.engines.analyse(audio);
    const joined = [];
    for (const turn of turns) {
      const who = this.conversation.who(turn.voice, turn.end - turn.start);
      if (process.env.AURA_DEBUG) this.log(`turn ${turn.start.toFixed(2)}-${turn.end.toFixed(2)} of ${(audio.length / DEVICE_RATE).toFixed(2)} s -> ${who.label} (${who.match.toFixed(2)})`);
      const last = joined.at(-1);
      if (last && last.who.label === who.label) {
        last.end = turn.end;
        last.overlap ||= turn.overlap;
        last.who.certain ||= who.certain;
      } else {
        joined.push({ start: turn.start, end: turn.end, overlap: turn.overlap, who });
      }
    }
    // Speech recognition gets everything up to the neighbouring turn, so a short first
    // word that the turn model skipped ("Great.") is not lost.
    joined.forEach((turn, i) => {
      turn.from = i ? joined[i - 1].end : 0;
      turn.to = i < joined.length - 1 ? joined[i + 1].start : audio.length / DEVICE_RATE;
    });
    return joined;
  }

  async work() {
    if (this.working) return;
    this.working = true;
    try {
      while (this.waiting.length && !this.closed) {
        const { audio, ended, at } = this.waiting.shift();
        const { source, target, speak } = this.config;
        for (const turn of await this.whoSpoke(audio)) {
          if (this.closed) break;
          const { who } = turn;
          const tag = {
            conversation: this.conversation.id,
            speaker: who.label,
            ref: this.conversation.ref(who.label),
            at: Number((at + turn.start).toFixed(1)),
            seconds: Number((turn.end - turn.start).toFixed(1)),
          };
          this.send({ type: 'turn', ...tag, self: who.self, certain: who.certain, overlap: turn.overlap, match: Number(who.match.toFixed(2)) });
          // The wearer's own speech is recognised only so it can be left out: it is not
          // turned into text, translated or spoken back.
          if (who.self) {
            this.note({ kind: 'self', at: tag.at, seconds: tag.seconds });
            continue;
          }
          const from = Math.max(0, Math.round(Math.min(turn.from, turn.start - TURN_PADDING) * DEVICE_RATE));
          const to = Math.min(audio.length, Math.round(Math.max(turn.to, turn.end + TURN_PADDING) * DEVICE_RATE));
          const heard = await this.engines.transcribe(audio.slice(from, to), source);
          if (!heard.text) continue;
          const id = this.nextCaption++;
          const caption = { type: 'caption', id, ...tag, text: heard.text, source, target, sttMs: heard.ms };
          if (source !== target) {
            const translated = await this.engines.translate(heard.text, source, target);
            caption.translation = translated.text;
            caption.mtMs = translated.ms;
          }
          // lagMs: how long after the talker stopped the device gets this message.
          caption.lagMs = Math.round(performance.now() - ended);
          this.send(caption);
          // The wearer's own words (their name, "excuse me"): tell the device at once so it can buzz.
          const mentions = findWatched(heard.text, this.config.watch);
          for (const m of caption.translation ? findWatched(caption.translation, this.config.watch) : []) {
            if (!mentions.some((seen) => seen.word === m.word)) mentions.push(m);
          }
          for (const m of mentions) this.send({ type: 'mention', ...tag, caption: id, word: m.word, heard: m.heard, exact: m.exact });
          this.note({ kind: 'caption', at: tag.at, speaker: who.label, text: heard.text, translation: caption.translation, mentions: mentions.map((m) => m.word) });
          // Speech is made on the side, so the next sentence's text does not wait for it.
          if (speak && source !== target) {
            this.speaking = this.speaking
              .then(() => this.say(id, caption.translation, target, ended))
              .catch((error) => this.log(`speech: ${error.message}`));
          }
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
