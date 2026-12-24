// Runs one group of models on its own thread. Model inference blocks the thread it runs
// on, so the sound classifier and the language models each get a worker and the main
// thread stays free to receive audio from every device.
import { parentPort, workerData } from 'node:worker_threads';
import { Engines } from './engines.mjs';

const engines = new Engines({ log: (text) => parentPort.postMessage({ log: text }) });

parentPort.on('message', async ({ id, method, args }) => {
  try {
    parentPort.postMessage({ id, result: await engines[method](...args) });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});

await engines.load(workerData.role);
parentPort.postMessage({ loaded: true });
