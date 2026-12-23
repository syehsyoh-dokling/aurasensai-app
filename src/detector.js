// Recognises sound events with YAMNet (521 AudioSet classes), running in the browser.
// It listens to the raw input, not the cleaned-up voice, because the sounds we want to
// catch are exactly the ones the denoiser removes.
import { AudioClassifier, FilesetResolver } from '@mediapipe/tasks-audio';
import { ALERTS } from './sounds.js';

const WINDOW = 48000; // classify the most recent second
const HOP_CHUNKS = 2; // every second 250 ms chunk, i.e. twice a second
const HOLD_MS = 1500; // an alert stays "active" this long after the sound was last heard
const REFIRE_MS = 8000; // do not announce the same sound again within this time
const INSTANT = 0.55; // one window this confident is enough
const RIVAL_RATIO = 0.6; // ignore a group that is much weaker than the strongest one

/**
 * Turns one window of class scores into a score per alert group. Related classes are
 * combined ("beep" 0.3 + "buzzer" 0.3 + "smoke alarm" 0.2 is stronger evidence than any
 * one of them), and a group that is clearly weaker than the best one is dropped, because
 * a single sound often lights up neighbouring classes.
 */
export function scoreAlerts(scores) {
  const result = new Map();
  let best = 0;
  for (const alert of ALERTS) {
    let miss = 1;
    for (const label of alert.labels) miss *= 1 - (scores.get(label) ?? 0);
    const score = 1 - miss;
    result.set(alert.id, score);
    if (score > best) best = score;
  }
  for (const [id, score] of result) if (score < best * RIVAL_RATIO) result.set(id, 0);
  return result;
}

export class Detector extends EventTarget {
  constructor() {
    super();
    this.classifier = null;
    this.buffer = new Float32Array(WINDOW);
    this.chunks = 0;
    this.filled = 0;
    this.enabled = new Set();
    this.state = new Map(ALERTS.map((a) => [a.id, { hits: [], lastHeard: 0, lastFired: -Infinity, active: false }]));
  }

  async load() {
    const base = import.meta.env.BASE_URL;
    const fileset = await FilesetResolver.forAudioTasks(base + 'mediapipe');
    this.classifier = await AudioClassifier.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: base + 'models/yamnet.tflite' },
      maxResults: 10,
      scoreThreshold: 0.05,
    });
  }

  setEnabled(ids) {
    this.enabled = new Set(ids);
  }

  reset() {
    this.buffer.fill(0);
    this.filled = 0;
    this.chunks = 0;
    for (const s of this.state.values()) Object.assign(s, { hits: [], lastHeard: 0, lastFired: -Infinity, active: false });
  }

  /** Any enabled alert currently sounding? Used to let the surroundings back through. */
  get anyActive() {
    for (const [id, s] of this.state) if (s.active && this.enabled.has(id)) return true;
    return false;
  }

  push(samples) {
    if (!this.classifier) return;
    this.buffer.copyWithin(0, samples.length);
    this.buffer.set(samples, WINDOW - samples.length);
    this.filled = Math.min(WINDOW, this.filled + samples.length);
    if (++this.chunks % HOP_CHUNKS !== 0 || this.filled < WINDOW) return;
    this.classify();
  }

  classify() {
    const scores = new Map();
    for (const result of this.classifier.classify(this.buffer, 48000)) {
      for (const c of result.classifications[0].categories) {
        if (c.score > (scores.get(c.categoryName) ?? 0)) scores.set(c.categoryName, c.score);
      }
    }
    const top = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const groupScores = scoreAlerts(scores);
    const now = performance.now();

    for (const alert of ALERTS) {
      const s = this.state.get(alert.id);
      const score = groupScores.get(alert.id);
      const hit = score >= alert.threshold;
      s.hits.push(hit);
      if (s.hits.length > 3) s.hits.shift();
      if (hit) s.lastHeard = now;

      // Two of the last three windows (alarms beep on and off), or one very confident
      // window, before we interrupt the user.
      const confirmed = hit && (score >= INSTANT || s.hits.filter(Boolean).length >= 2);
      if (confirmed && this.enabled.has(alert.id)) {
        s.active = true;
        if (now - s.lastFired > REFIRE_MS) {
          s.lastFired = now;
          this.dispatchEvent(new CustomEvent('alert', { detail: { alert, score } }));
        }
      }
      if (s.active && now - s.lastHeard > HOLD_MS) s.active = false;
    }
    this.dispatchEvent(new CustomEvent('labels', { detail: { top } }));
  }
}
