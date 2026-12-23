// The audio graph:
//
//   source ─► AuraProcessor ─┬─ voice ───────► voiceGain ───┐
//   (mic or demo clip)       └─ surroundings ─► ambientGain ─┴─► clarity EQ ─► limiter ─► volume ─► ears
//
// "Original" is simply both gains at 1 with the EQ flat, so switching between Original
// and AURASENSAI is instant and level-matched.
import workletUrl from './worklet/aura-processor.js?worker&url';

const db = (value) => 10 ** (value / 20);

export const MODES = {
  conversation: {
    name: 'Conversation',
    hint: 'Voices up front, the room pushed far back.',
    voiceDb: 0,
    ambientDb: -26,
    duckDb: 0,
  },
  aware: {
    name: 'Aware',
    hint: 'You still hear the world; it steps back while someone speaks.',
    voiceDb: 0,
    ambientDb: -8,
    duckDb: -10,
  },
  calm: {
    name: 'Calm',
    hint: 'Everything softer, for loud or overwhelming places.',
    voiceDb: -5,
    ambientDb: -32,
    duckDb: 0,
  },
};

export class Engine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.source = null;
    this.stream = null;
    this.running = false;
    this.settings = {
      enhanced: true,
      mode: 'conversation',
      ambientDb: MODES.conversation.ambientDb,
      clarity: 0.4,
      volume: 0.8,
      letThrough: true,
    };
    this.speechActive = false;
    this.speechUntil = 0;
    this.alertActive = false;
    this.ambientGainDb = 0;
  }

  async ensureContext() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    if (this.ctx.sampleRate !== 48000) {
      throw new Error('This device cannot run audio at 48 kHz, which the voice engine needs.');
    }
    await this.ctx.audioWorklet.addModule(workletUrl);
    const ctx = this.ctx;

    this.node = new AudioWorkletNode(ctx, 'aura-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 2,
      outputChannelCount: [1, 1],
    });
    this.node.port.onmessage = (event) => this.onWorkletMessage(event.data);
    this.node.onprocessorerror = () => this.dispatchEvent(new CustomEvent('error', { detail: 'The audio engine stopped unexpectedly.' }));

    this.voiceGain = ctx.createGain();
    this.ambientGain = ctx.createGain();
    this.presence = ctx.createBiquadFilter();
    this.presence.type = 'peaking';
    this.presence.frequency.value = 3000;
    this.presence.Q.value = 0.9;
    this.shelf = ctx.createBiquadFilter();
    this.shelf.type = 'highshelf';
    this.shelf.frequency.value = 5500;
    // A fast limiter so a sudden loud sound can never come through louder than the user set.
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -8;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.12;
    this.master = ctx.createGain();

    this.node.connect(this.voiceGain, 0);
    this.node.connect(this.ambientGain, 1);
    this.voiceGain.connect(this.presence);
    this.ambientGain.connect(this.presence);
    this.presence.connect(this.shelf).connect(this.limiter).connect(this.master).connect(ctx.destination);
    this.applyMix(true);
    if (this.speechFeed) this.setSpeechFeed(true);
  }

  async startMicrophone() {
    await this.ensureContext();
    this.stopSource();
    // The browser's own processing is switched off: AURASENSAI does that job, and needs
    // the untouched sound to be able to hear alarms and doorbells.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.node);
    await this.resume();
  }

  async startClip(url) {
    await this.ensureContext();
    this.stopSource();
    const data = await (await fetch(url)).arrayBuffer();
    const buffer = await this.ctx.decodeAudioData(data);
    this.source = this.ctx.createBufferSource();
    this.source.buffer = buffer;
    this.source.loop = true;
    this.source.connect(this.node);
    this.source.start();
    this.clipStartedAt = this.ctx.currentTime;
    this.clipDuration = buffer.duration;
    await this.resume();
  }

  async resume() {
    await this.ctx.resume();
    this.running = true;
    this.dispatchEvent(new CustomEvent('state'));
  }

  stopSource() {
    if (this.source) {
      try {
        this.source.stop?.();
      } catch {
        /* a microphone source has no stop() */
      }
      this.source.disconnect();
      this.source = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  async stop() {
    this.stopSource();
    this.running = false;
    if (this.ctx) await this.ctx.suspend();
    this.dispatchEvent(new CustomEvent('state'));
  }

  update(patch) {
    Object.assign(this.settings, patch);
    if (patch.mode) this.settings.ambientDb = MODES[patch.mode].ambientDb;
    this.applyMix();
  }

  setAlertActive(active) {
    if (active === this.alertActive) return;
    this.alertActive = active;
    this.applyMix();
  }

  /** Works out what the listener should hear right now and glides the gains there. */
  applyMix(immediate = false) {
    if (!this.ctx) return;
    const s = this.settings;
    const mode = MODES[s.mode];
    let voiceDb = 0;
    let ambientDb = 0;
    let presenceDb = 0;
    let shelfDb = 0;
    let opening = false;

    if (s.enhanced) {
      voiceDb = mode.voiceDb;
      ambientDb = s.ambientDb;
      if (this.speechActive) ambientDb += mode.duckDb;
      if (s.letThrough && this.alertActive) {
        ambientDb = Math.max(ambientDb, -3);
        opening = true;
      }
      presenceDb = 8 * s.clarity;
      shelfDb = 5 * s.clarity;
    }
    this.ambientGainDb = ambientDb;
    this.voiceGainDb = voiceDb;

    const now = this.ctx.currentTime;
    const glide = (param, value, tau) => {
      if (immediate) param.value = value;
      else param.setTargetAtTime(value, now, tau);
    };
    glide(this.voiceGain.gain, db(voiceDb), 0.06);
    glide(this.ambientGain.gain, db(ambientDb), opening ? 0.03 : 0.12);
    glide(this.presence.gain, presenceDb, 0.06);
    glide(this.shelf.gain, shelfDb, 0.06);
    glide(this.master.gain, s.volume * (this.ducked ? 0.25 : 1), 0.04);
  }

  /** Turns the stream of voice audio for speech recognition on or off. */
  setSpeechFeed(on) {
    this.speechFeed = on;
    this.node?.port.postMessage({ type: 'feed', on });
  }

  /** Lowers the live sound while a translation is being read aloud. */
  setDucked(ducked) {
    if (ducked === this.ducked) return;
    this.ducked = ducked;
    this.applyMix();
  }

  onWorkletMessage(message) {
    if (message.type === 'tap') {
      this.dispatchEvent(new CustomEvent('tap', { detail: message.samples }));
      return;
    }
    if (message.type === 'speech') {
      this.dispatchEvent(new CustomEvent('speech', { detail: message }));
      return;
    }
    const now = performance.now();
    if (message.vad > 0.6) this.speechUntil = now + 500;
    const speaking = now < this.speechUntil;
    if (speaking !== this.speechActive) {
      this.speechActive = speaking;
      this.applyMix();
    }
    this.dispatchEvent(
      new CustomEvent('meter', {
        detail: {
          raw: message.raw,
          voice: message.voice * db(this.voiceGainDb ?? 0),
          ambient: message.ambient * db(this.ambientGainDb),
          speaking,
        },
      }),
    );
  }
}
