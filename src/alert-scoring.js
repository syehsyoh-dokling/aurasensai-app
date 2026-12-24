// Shared by the browser detector and the device server: turns class scores into a score
// per alert group.
import { ALERTS } from './sounds.js';

const RIVAL_RATIO = 0.6; // ignore a group that is much weaker than the strongest one

/**
 * Related classes are combined ("beep" 0.3 + "buzzer" 0.3 + "smoke alarm" 0.2 is stronger
 * evidence than any one of them), and a group that is clearly weaker than the best one is
 * dropped, because a single sound often lights up neighbouring classes.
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
