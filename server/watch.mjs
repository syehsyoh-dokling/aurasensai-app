// Personal trigger words: the wearer's name, "excuse me", a queue number. When one turns up
// in what somebody said, the device is told so it can buzz.

const MAX_WORDS = 20;
const MAX_LENGTH = 40;
const NO_SPACES = /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/; // Thai, Japanese, Chinese, Korean

function normalise(text) {
  return String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

function tokens(text) {
  return normalise(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** True when the two words differ by at most one letter added, dropped or changed. */
function nearly(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Cleans up what a device sent as its list of words. */
export function cleanWatchList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const words = [];
  for (const item of list) {
    const word = String(item ?? '').trim().slice(0, MAX_LENGTH);
    const key = normalise(word);
    if (!tokens(word).length || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
    if (words.length === MAX_WORDS) break;
  }
  return words;
}

/**
 * Which of the words were said in this text: [{ word, heard, exact }].
 * Speech recognition often gets a name one letter wrong, so words of five letters or more
 * also match when one letter differs; `exact` is false for those.
 */
export function findWatched(text, words) {
  const said = tokens(text);
  const packed = normalise(text).replace(/\s+/g, '');
  const found = [];
  for (const word of words) {
    if (NO_SPACES.test(word)) {
      // These scripts are written without spaces, so there are no words to line up.
      if (packed.includes(normalise(word).replace(/\s+/g, ''))) found.push({ word, heard: word, exact: true });
      continue;
    }
    const wanted = tokens(word);
    for (let at = 0; at + wanted.length <= said.length; at++) {
      let exact = true;
      let ok = true;
      for (let k = 0; k < wanted.length && ok; k++) {
        const a = wanted[k];
        const b = said[at + k];
        if (a === b) continue;
        exact = false;
        ok = a.length >= 5 && nearly(a, b);
      }
      if (!ok) continue;
      found.push({ word, heard: said.slice(at, at + wanted.length).join(' '), exact });
      break;
    }
  }
  return found;
}
