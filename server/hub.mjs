// The server's view of the models: the same calls as Engines, carried out on three worker
// threads — sound events, text (speech recognition and translation), and voices.
import { Worker } from 'node:worker_threads';
import { canSpeak, ttsMode } from './engines.mjs';

class Remote {
  constructor(role, log) {
    this.pending = new Map();
    this.nextId = 1;
    this.worker = new Worker(new URL('./engine-worker.mjs', import.meta.url), { workerData: { role } });
    this.loaded = new Promise((resolve, reject) => {
      this.worker.on('message', (message) => {
        if (message.log) return log(message.log);
        if (message.loaded) return resolve();
        const waiting = this.pending.get(message.id);
        if (!waiting) return;
        this.pending.delete(message.id);
        if (message.error) waiting.reject(new Error(message.error));
        else waiting.resolve(message.result);
      });
      this.worker.on('error', (error) => {
        reject(error);
        for (const waiting of this.pending.values()) waiting.reject(error);
        this.pending.clear();
      });
    });
  }

  call(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, method, args });
    });
  }
}

export class EngineHub {
  constructor({ log = console.log } = {}) {
    this.ttsMode = ttsMode();
    this.sound = new Remote('sound', log);
    this.language = new Remote('language', log);
    this.voice = new Remote('voice', log);
  }

  load() {
    return Promise.all([this.sound.loaded, this.language.loaded, this.voice.loaded]);
  }

  canSpeak(language) {
    return canSpeak(this.ttsMode, language);
  }

  classify(clip) {
    return this.sound.call('classify', clip);
  }

  analyse(audio) {
    return this.language.call('analyse', audio);
  }

  embed(audio) {
    return this.language.call('embed', audio);
  }

  transcribe(audio, source) {
    return this.language.call('transcribe', audio, source);
  }

  translate(text, source, target) {
    return this.language.call('translate', text, source, target);
  }

  prepare(source, target, speak) {
    const jobs = [this.language.call('prepare', source, target)];
    if (speak) jobs.push(this.voice.call('prepareVoice', target));
    return Promise.all(jobs);
  }

  speak(text, language) {
    return this.voice.call('speak', text, language);
  }
}
