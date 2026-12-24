// Who and what is in one conversation. Every source of sound gets a short label that is
// unique inside the conversation, and a full reference that is unique everywhere:
//
//   H1, H2, …  a person speaking (other than the wearer of the device)
//   N1, N2, …  a noise that comes and goes (a horn, a dog, a phone)
//   B1, B2, …  background noise that stays (traffic, a fan, music, other tables), found by
//              the sound level between words; a new label when it stops or changes a lot
//   self       the wearer of the device, recognised from an enrolled voice sample
//
//   full reference:  <account>-<date>-<random>/<label>   e.g.  budi-20261224-k3f9q2/H1
//
// Only H sources are shown or spoken to the wearer. N and B are named so they can be
// dropped on purpose; the wearer's own speech is recognised so it is not played back.
import crypto from 'node:crypto';
import { alertForLabel } from '../src/sounds.js';

const SAME_VOICE = 0.5; // voices this alike (cosine) are the same person
const LOOSE_MATCH = 0.4; // enough for a short turn, where the fingerprint is rougher
const MIN_NEW_SPEAKER = 1.2; // seconds of speech needed before a new person is declared

// AudioSet classes that are speech itself or say nothing useful about a source.
const NOT_A_SOURCE = new Set([
  'Speech', 'Male speech, man speaking', 'Female speech, woman speaking', 'Child speech, kid speaking',
  'Conversation', 'Narration, monologue', 'Speech synthesizer', 'Whispering', 'Silence', 'Sound effect',
  'Inside, small room', 'Inside, large room or hall', 'Inside, public space', 'Outside, urban or manmade',
  'Outside, rural or natural', 'Field recording',
]);

// AudioSet classes that are steady surroundings rather than an event.
const BACKGROUND = new Set([
  'Noise', 'Environmental noise', 'Static', 'White noise', 'Pink noise', 'Hum', 'Mains hum', 'Rumble',
  'Hubbub, speech noise, speech babble', 'Crowd', 'Chatter', 'Wind', 'Wind noise (microphone)', 'Rustling leaves',
  'Rain', 'Rain on surface', 'Raindrop', 'Stream', 'Waterfall', 'Ocean', 'Waves, surf',
  'Traffic noise, roadway noise', 'Vehicle', 'Car', 'Engine', 'Idling', 'Air conditioning', 'Mechanical fan',
  'Music', 'Background music', 'Television', 'Radio',
]);

const HEARD_AT = 0.25; // class probability that counts as "this sound is here"
const CLEAR_AT = 0.5; // a noise this certain is named at once
const BACKGROUND_CHECKS = 3; // a background must be there this many seconds in a row
const BACKGROUND_FLOOR_DB = -50; // quieter than this between words is a quiet room
const BACKGROUND_CHANGE_DB = 10; // a jump this big is a different background
const BACKGROUND_GUESS_AT = 0.1; // class probability worth mentioning as a guess
const GONE_AFTER_MS = 4000; // a sound that was quiet this long is a new occurrence next time

function cosine(a, b) {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / Math.sqrt(aa * bb + 1e-12);
}

export function cleanAccount(value) {
  const text = String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return text || 'guest';
}

export function encodeVoice(voice) {
  return Buffer.from(new Float32Array(voice).buffer).toString('base64');
}

export function decodeVoice(text) {
  try {
    const bytes = Buffer.from(String(text), 'base64');
    if (bytes.length < 64 || bytes.length > 4096 || bytes.length % 4) return null;
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  } catch {
    return null;
  }
}

export class Conversation {
  constructor(account, now = new Date()) {
    const date = now.toISOString().slice(0, 10).replace(/-/g, '');
    const random = crypto.randomBytes(4).toString('base64url').slice(0, 6).toLowerCase().replace(/[^a-z0-9]/g, 'x');
    this.id = `${cleanAccount(account)}-${date}-${random}`;
    this.self = null; // the wearer's voice fingerprint
    this.speakers = []; // { label, voice, turns }
    this.lastSpeaker = null;
    this.sounds = new Map(); // key -> { label, kind, name, streak, announced, lastHeard }
    this.counts = { N: 0, B: 0 };
    this.bg = { level: null, candidate: 0, streak: 0, quiet: 0 };
    this.backgroundGuess = null;
  }

  ref(label) {
    return `${this.id}/${label}`;
  }

  /**
   * Whose voice is this? Returns { label, self, certain, match }. `seconds` is how much
   * speech the fingerprint was made from; short turns are matched but never start a new person.
   */
  who(voice, seconds) {
    const short = seconds < MIN_NEW_SPEAKER;
    const need = short ? LOOSE_MATCH : SAME_VOICE;
    const selfMatch = this.self ? cosine(voice, this.self) : -1;
    let best = null;
    let bestMatch = -1;
    for (const speaker of this.speakers) {
      const match = cosine(voice, speaker.voice);
      if (match > bestMatch) [best, bestMatch] = [speaker, match];
    }
    if (selfMatch >= need && selfMatch >= bestMatch) {
      return { label: 'self', self: true, certain: !short, match: selfMatch };
    }
    if (best && bestMatch >= need) {
      // Keep a running average so the fingerprint improves as the person keeps talking.
      for (let i = 0; i < voice.length; i++) best.voice[i] += (voice[i] - best.voice[i]) / (best.turns + 1);
      best.turns++;
      this.lastSpeaker = best;
      return { label: best.label, self: false, certain: !short, match: bestMatch };
    }
    if (short) {
      // Too little speech to tell: take the closest person heard so far, and say it is a
      // guess. It is never guessed to be the wearer, so a short word is shown rather than lost.
      return { label: (best ?? this.lastSpeaker)?.label ?? 'H?', self: false, certain: false, match: Math.max(bestMatch, selfMatch) };
    }
    const speaker = { label: `H${this.speakers.length + 1}`, voice: Float32Array.from(voice), turns: 1 };
    this.speakers.push(speaker);
    this.lastSpeaker = speaker;
    return { label: speaker.label, self: false, certain: true, match: 1 };
  }

  /**
   * A sound the alert logic has just confirmed. Returns its label, and `fresh` when this
   * occurrence had not been reported yet.
   */
  confirm(name, now) {
    let source = this.sounds.get(name);
    if (!source) {
      source = { label: null, kind: 'N', name, streak: 1, announced: false, lastHeard: now };
      this.sounds.set(name, source);
    }
    const fresh = !source.announced;
    if (!source.label) source.label = `N${++this.counts.N}`;
    source.announced = true;
    source.lastHeard = now;
    return { label: source.label, fresh };
  }

  /**
   * Takes one sound check (class name -> probability) and returns the sources that have
   * just appeared: [{ label, kind: 'noise' | 'background', name, score }].
   */
  hear(scores, now) {
    if (process.env.AURA_DEBUG) {
      const top = [...scores].filter(([n, s]) => s >= 0.05 && !NOT_A_SOURCE.has(n)).sort((a, b) => b[1] - a[1]).slice(0, 6);
      console.log('heard: ' + top.map(([n, s]) => `${n} ${s.toFixed(2)}${BACKGROUND.has(n) ? ' (B)' : ''}`).join(' | '));
    }
    const present = new Map();
    this.backgroundGuess = null;
    let guessScore = BACKGROUND_GUESS_AT;
    for (const [className, score] of scores) {
      if (BACKGROUND.has(className)) {
        // Steady surroundings are found by their level (see background()); the class is only a guess at what it is.
        if (score > guessScore) [this.backgroundGuess, guessScore] = [className, score];
        continue;
      }
      if (score < HEARD_AT || NOT_A_SOURCE.has(className)) continue;
      // Classes that mean the same thing to a listener (the alert groups) share one source.
      const name = alertForLabel(className)?.name ?? className;
      if (!(score <= present.get(name))) present.set(name, score);
    }
    const appeared = [];
    for (const [name, score] of present) {
      let source = this.sounds.get(name);
      if (!source) {
        source = { label: null, kind: 'N', name, streak: 0, announced: false, lastHeard: -Infinity };
        this.sounds.set(name, source);
      }
      if (now - source.lastHeard > GONE_AFTER_MS) {
        source.streak = 0;
        source.announced = false;
      }
      source.streak++;
      source.lastHeard = now;
      // A noise must be clear, or be there twice running.
      if (source.announced || !(score >= CLEAR_AT || source.streak >= 2)) continue;
      if (!source.label) source.label = `N${++this.counts.N}`;
      source.announced = true;
      appeared.push({ label: source.label, kind: 'noise', name, score: Number(score.toFixed(2)) });
    }
    return appeared;
  }

  /**
   * Takes the sound level between words over the last second (dB relative to full scale,
   * or null when there was no gap to measure). Returns a new background source when one
   * has settled in: { label, kind: 'background', name, guess, levelDb }, else null.
   */
  background(levelDb) {
    if (levelDb === null) return null;
    const bg = this.bg;
    if (levelDb < BACKGROUND_FLOOR_DB) {
      if (++bg.quiet >= BACKGROUND_CHECKS) bg.level = null; // it stopped: the next one is a new source
      bg.streak = 0;
      return null;
    }
    bg.quiet = 0;
    if (bg.level !== null && Math.abs(levelDb - bg.level) < BACKGROUND_CHANGE_DB) {
      bg.level += (levelDb - bg.level) * 0.2; // the same background, drifting a little
      bg.streak = 0;
      return null;
    }
    // Something new, or much louder or quieter than before: it must stay to count.
    bg.candidate = bg.streak ? bg.candidate + (levelDb - bg.candidate) / (bg.streak + 1) : levelDb;
    if (++bg.streak < BACKGROUND_CHECKS) return null;
    bg.level = bg.candidate;
    bg.streak = 0;
    return { label: `B${++this.counts.B}`, kind: 'background', name: 'Background noise', guess: this.backgroundGuess, levelDb: Math.round(bg.level) };
  }
}
