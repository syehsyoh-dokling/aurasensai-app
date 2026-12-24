// AURASENSAI device server. Hearing devices without a phone (Wi-Fi or mobile data) stream
// their microphone here and get back alerts, captions, translated speech and cleaned audio.
//
//   node server/index.mjs
//
// Settings (environment variables):
//   PORT              port to listen on (default 8787)
//   AURA_TOKEN        shared secret devices must send; leave unset only on your own machine
//   AURA_MAX_DEVICES  how many devices may be connected at once (default 4)
//   AURA_MT           auto | m2m100 | opus   (default auto: OPUS-MT for its nine languages, M2M100 for the rest)
//   AURA_SUMMARY      rules | claude | off   (default rules; claude sends the conversation's text to Anthropic)
//   AURA_TTS          local | google | off   (default local)
//   GOOGLE_TTS_KEY    API key for Google Cloud Text-to-Speech, needed for AURA_TTS=google
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { loadRnnoise } from './audio.mjs';
import { mtMode, offeredLanguages } from './engines.mjs';
import { EngineHub } from './hub.mjs';
import { Session } from './session.mjs';

const PORT = Number(process.env.PORT ?? 8787);
const TOKEN = process.env.AURA_TOKEN ?? '';
const MAX_DEVICES = Number(process.env.AURA_MAX_DEVICES ?? 4);
const HELLO_TIMEOUT_MS = 10000;

const log = (text) => console.log(new Date().toISOString().slice(11, 19), text);

function tokenMatches(given) {
  if (!TOKEN) return true;
  const a = crypto.createHash('sha256').update(String(given ?? '')).digest();
  const b = crypto.createHash('sha256').update(TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}

const engines = new EngineHub({ log });
const sessions = new Set();
let ready = false;
let nextId = 1;

const server = http.createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ready, devices: sessions.size, maxDevices: MAX_DEVICES, tts: engines.ttsMode }));
    return;
  }
  // What a device may put in its language menus, and which of them can be spoken.
  if (request.url === '/languages') {
    const languages = offeredLanguages();
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ languages, spoken: Object.keys(languages).filter((code) => engines.canSpeak(code)), translation: mtMode() }));
    return;
  }
  // A test page that uses this computer's microphone as the device.
  if (request.url === '/live') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fs.readFileSync(new URL('./live.html', import.meta.url)));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('AURASENSAI device server. Devices connect by WebSocket at /v1/stream. Microphone test page: /live\n');
});

const sockets = new WebSocketServer({ server, path: '/v1/stream', maxPayload: 256 * 1024 });

sockets.on('connection', (socket, request) => {
  const id = nextId++;
  const from = request.socket.remoteAddress;
  let session = null;
  const send = (message) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(message));
  const sendBinary = (bytes) => socket.readyState === socket.OPEN && socket.send(bytes, { binary: true });
  const refuse = (message) => {
    send({ type: 'error', message });
    socket.close(1008, message);
  };

  if (!ready) return refuse('The server is still loading its models. Try again in a minute.');
  if (sessions.size >= MAX_DEVICES) return refuse('The server is full.');
  const helloTimer = setTimeout(() => refuse('No hello message received.'), HELLO_TIMEOUT_MS);

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      if (session) session.pushAudio(data);
      return;
    }
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return refuse('Text messages must be JSON.');
    }
    if (message.type === 'ping') return send({ type: 'pong' });
    if (message.type === 'enroll' && session) return session.enroll(message);
    if (message.type === 'transcript' && session) return session.transcript();
    if (message.type === 'summary' && session) {
      return session.summary().catch((error) => send({ type: 'error', message: 'Could not summarise: ' + error.message }));
    }
    if (message.type !== 'hello' && message.type !== 'config') return;
    if (!session) {
      if (message.type !== 'hello') return refuse('Say hello first.');
      if (!tokenMatches(message.token)) return refuse('Wrong token.');
      clearTimeout(helloTimer);
      session = new Session({ id, send, sendBinary, engines, rnnoise, log });
      sessions.add(session);
      log(`device ${id} connected from ${from} (${message.device ?? 'unnamed'})`);
    }
    session.configure(message).catch((error) => {
      log(`device ${id}: ${error.message}`);
      send({ type: 'error', message: 'Could not prepare that language pair: ' + error.message });
    });
  });

  socket.on('close', () => {
    clearTimeout(helloTimer);
    if (!session) return;
    session.close();
    sessions.delete(session);
    log(`device ${id} disconnected`);
  });
  socket.on('error', (error) => log(`device ${id}: ${error.message}`));
});

const rnnoise = await loadRnnoise();
server.listen(PORT, () => log(`listening on port ${PORT}${TOKEN ? '' : ' — no AURA_TOKEN set, anyone who can reach this port may connect'}`));
await engines.load();
ready = true;
log('ready for devices');
