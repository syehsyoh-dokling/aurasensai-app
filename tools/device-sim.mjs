// Stands in for a hearing device: plays a WAV file into the device server at real-time
// speed, exactly as a device's microphone would, and prints what comes back.
//
//   node tools/device-sim.mjs --file public/demo/street.wav --source en --target es
//
// Options: --url ws://host:8787/v1/stream  --token SECRET  --enhance  --no-speak  --out DIR
//          --account NAME  --enrol WEARER.wav (the wearer's voice sample, played first)
//          --watch "Budi,excuse me" (words to be told about)  --summary (ask for the note at the end)
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { floatToPcm16, pcm16ToFloat, readWav, writeWav } from '../server/audio.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes('--' + name);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};

const url = option('url', 'ws://localhost:8787/v1/stream');
const file = option('file', 'public/demo/street.wav');
const outDir = option('out', 'tools/out/sim');
const CHUNK = 640; // 40 ms at 16 kHz

function to16k({ samples, sampleRate }) {
  if (sampleRate === 16000) return samples;
  if (sampleRate !== 48000) throw new Error('The simulator reads 16 kHz or 48 kHz WAV files.');
  const out = new Float32Array(Math.floor(samples.length / 3));
  for (let i = 0; i < out.length; i++) out[i] = (samples[i * 3] + samples[i * 3 + 1] + samples[i * 3 + 2]) / 3;
  return out;
}

const audio = to16k(readWav(file));
// --enrol FILE: the wearer reads a sentence first, so the server can learn their voice.
const enrolFile = option('enrol', '');
const enrol = enrolFile ? to16k(readWav(enrolFile)) : new Float32Array(0);
const lead = enrol.length ? enrol.length + 16000 * 2 : 0; // the sample, then two seconds of quiet
const tail = new Float32Array(16000 * 2); // two seconds of quiet so the last sentence ends
const stream = new Float32Array(lead + audio.length + tail.length);
stream.set(enrol);
stream.set(audio, lead);

const socket = new WebSocket(url);
const speech = [];
const clean = [];
let started = 0;
let sentAll = 0;
let expecting = 0;
let voice = false;
let quietTimer = null;
let askedSummary = false;
const stamp = () => ((performance.now() - started) / 1000).toFixed(1).padStart(5) + ' s';

function finish() {
  fs.mkdirSync(outDir, { recursive: true });
  const name = path.basename(file, '.wav');
  if (speech.length) writeWav(path.join(outDir, name + '_speech.wav'), pcm16ToFloat(Buffer.concat(speech)), 16000);
  if (clean.length) writeWav(path.join(outDir, name + '_clean.wav'), pcm16ToFloat(Buffer.concat(clean)), 16000);
  console.log(`done. speech audio: ${speech.length ? 'saved' : 'none'}, cleaned audio: ${clean.length ? 'saved' : 'none'} (${outDir})`);
  // --summary: ask for the after-conversation note before hanging up.
  if (flag('summary') && !askedSummary) {
    askedSummary = true;
    socket.send(JSON.stringify({ type: 'summary' }));
    setTimeout(() => socket.close(), 60000);
    return;
  }
  socket.close();
}

function settle() {
  clearTimeout(quietTimer);
  if (sentAll && !expecting) quietTimer = setTimeout(finish, 12000);
}

socket.on('open', () => {
  socket.send(
    JSON.stringify({
      type: 'hello',
      device: 'simulator',
      account: option('account', 'demo'),
      watch: option('watch', '').split(',').map((w) => w.trim()).filter(Boolean),
      token: option('token', ''),
      source: option('source', 'en'),
      target: option('target', 'id'),
      speak: !flag('no-speak'),
      enhance: flag('enhance'),
    }),
  );
});

socket.on('message', (data, isBinary) => {
  if (isBinary) {
    (data[0] === 0x02 ? speech : clean).push(Buffer.from(data.subarray(1)));
    return;
  }
  const message = JSON.parse(data.toString());
  if (message.type === 'ready' && !started) {
    console.log('ready:', JSON.stringify(message));
    voice = message.voice;
    if (enrol.length) {
      socket.send(JSON.stringify({ type: 'enroll', seconds: Math.ceil(enrol.length / 16000) + 1 }));
      console.log(`enrolling the wearer's voice first; the recording starts at ${(lead / 16000).toFixed(1)} s`);
    }
    started = performance.now();
    let offset = 0;
    const timer = setInterval(() => {
      // Send whatever real time says should have been sent by now.
      const due = Math.min(stream.length, Math.floor(((performance.now() - started) / 1000) * 16000));
      while (offset + CHUNK <= due) {
        socket.send(floatToPcm16(stream.subarray(offset, offset + CHUNK)));
        offset += CHUNK;
      }
      if (offset + CHUNK > stream.length) {
        clearInterval(timer);
        sentAll = 1;
        console.log(stamp(), 'end of file');
        settle();
      }
    }, 20);
    return;
  }
  // A caption with a translation is followed by its spoken version when the server has a voice.
  if (message.type === 'caption' && message.translation && voice) expecting++;
  if (message.type === 'speech-end') expecting--;
  if (message.voiceprint) message.voiceprint = `(${message.voiceprint.length} characters)`;
  if (message.type === 'summary') {
    console.log(stamp(), `summary by ${message.engine}${message.fellBack ? ' (fell back: ' + message.fellBack + ')' : ''}, ${message.ms} ms:\n${message.text}`);
    socket.close();
    return;
  }
  console.log(stamp(), JSON.stringify(message));
  settle();
});

socket.on('error', (error) => {
  console.error('connection failed:', error.message);
  process.exitCode = 1;
});
