import { parentPort, workerData } from 'node:worker_threads';

// The trusted runner is the only JS in this worker. No WASI or host imports.
// The fixtures use short sections (one-byte lengths) and have no memory, table,
// globals, start function, data, or custom sections. Reject everything else.
const bytes = workerData;
let offset = 8;
for (const section of [1, 3, 7, 10]) {
  const size = bytes[offset + 1];
  if (bytes[offset] !== section || !(size < 128)) throw Error('unsupported section');
  offset += 2 + size;
}
if (offset !== bytes.length) throw Error('unexpected section');
const { step } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
let index = 0;
function next(last) {
  const op = step(index++, last);
  if (!Number.isInteger(op)) throw Error('invalid operation');
  parentPort.postMessage(op);
}
parentPort.on('message', next);
next(0);
