// A short written summary of one conversation, made from its captions.
//
//   AURA_SUMMARY = rules   (default) picked out on this machine: who spoke, and the lines
//                          with numbers, questions or the wearer's trigger words
//   AURA_SUMMARY = claude  written by Claude. The conversation's text is sent to Anthropic.
//                          Needs ANTHROPIC_API_KEY (or an `ant auth login` profile).
//   AURA_SUMMARY = off
import Anthropic from '@anthropic-ai/sdk';
import { LANGUAGES } from './engines.mjs';

const MODEL = 'claude-opus-5-6';
const MAX_KEY_LINES = 8;

export function summaryMode() {
  const mode = (process.env.AURA_SUMMARY ?? 'rules').toLowerCase();
  return ['rules', 'claude', 'off'].includes(mode) ? mode : 'rules';
}

function clock(seconds) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function speakers(log) {
  const counts = new Map();
  for (const line of log) if (line.speaker) counts.set(line.speaker, (counts.get(line.speaker) ?? 0) + 1);
  return Object.fromEntries(counts);
}

/** No model: lists who spoke and repeats the lines most likely to matter. */
function byRules(log) {
  const said = log.filter((line) => line.kind === 'caption');
  const text = (line) => line.translation ?? line.text;
  const key = said.filter((line) => line.mentions?.length || /\d/.test(line.text) || /[?？]/.test(line.text));
  const lines = [];
  const counts = speakers(said);
  lines.push('People: ' + (Object.entries(counts).map(([who, n]) => `${who} (${n} ${n === 1 ? 'turn' : 'turns'})`).join(', ') || 'nobody was captioned'));
  const alerts = log.filter((line) => line.kind === 'alert');
  if (alerts.length) lines.push('Alerts: ' + alerts.map((a) => `${a.name} at ${clock(a.at)}`).join(', '));
  if (key.length) {
    lines.push('Lines with numbers, questions or your words:');
    for (const line of key.slice(0, MAX_KEY_LINES)) lines.push(`- ${clock(line.at)} ${line.speaker}: ${text(line)}`);
    if (key.length > MAX_KEY_LINES) lines.push(`- and ${key.length - MAX_KEY_LINES} more`);
  }
  return lines.join('\n');
}

let client = null;

async function byClaude(log, language) {
  client ??= new Anthropic();
  const transcript = log
    .map((line) => {
      if (line.kind === 'alert') return `[${clock(line.at)}] (alert: ${line.name})`;
      if (line.kind === 'self') return `[${clock(line.at)}] WEARER: (spoke for ${line.seconds} s; not transcribed)`;
      return `[${clock(line.at)}] ${line.speaker}: ${line.text}`;
    })
    .join('\n');
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low' },
    // If a safety check declines the request, the API reruns it on another model in the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system:
      'You write the after-conversation note for a person who is deaf or hard of hearing and followed the conversation through live captions on a hearing device. ' +
      'The transcript comes from automatic speech recognition, so words can be wrong; speakers are labelled H1, H2 and so on, and the wearer\'s own speech was deliberately not transcribed. ' +
      'Write the note in ' + (LANGUAGES[language] ?? 'english') + ', as plain text without markdown, in this order: ' +
      'one or two sentences on what the conversation was about; then, only where the transcript supports them, short lines for decisions and things someone asked the wearer to do, ' +
      'and for dates, times, amounts, names and places that were mentioned, each with the speaker label. ' +
      'Say so plainly when a detail looks misheard or is unclear rather than guessing, and do not add anything that was not said. Keep it under 150 words.',
    messages: [{ role: 'user', content: `Transcript of the conversation:\n\n${transcript}` }],
  });
  if (response.stop_reason === 'refusal') throw new Error('the model declined to summarise this conversation');
  const text = response.content.filter((block) => block.type === 'text').map((block) => block.text).join('').trim();
  if (!text) throw new Error('the model returned no text');
  return { text, model: response.model };
}

/**
 * log: [{ kind: 'caption' | 'self' | 'alert', at, speaker, text, translation, mentions, name, seconds }]
 * Returns { engine, text, people, captions } or null when summaries are switched off.
 */
export async function summarise(log, language) {
  const mode = summaryMode();
  if (mode === 'off') return null;
  const base = { people: speakers(log.filter((line) => line.kind === 'caption')), captions: log.filter((line) => line.kind === 'caption').length };
  if (!base.captions) return { ...base, engine: 'rules', text: 'Nothing was captioned in this conversation.' };
  if (mode === 'claude') {
    try {
      const written = await byClaude(log, language);
      return { ...base, engine: 'claude', model: written.model, text: written.text };
    } catch (error) {
      // The wearer still gets something: fall back to the note made on this machine.
      const why = error instanceof Anthropic.AuthenticationError ? 'no valid Anthropic credentials'
        : error instanceof Anthropic.RateLimitError ? 'rate limited'
        : error instanceof Anthropic.APIConnectionError ? 'could not reach the service'
        : String(error.message).split('. ')[0];
      return { ...base, engine: 'rules', fellBack: why, text: byRules(log) };
    }
  }
  return { ...base, engine: 'rules', text: byRules(log) };
}
