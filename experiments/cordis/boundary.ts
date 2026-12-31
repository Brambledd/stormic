import { Worker } from 'node:worker_threads';
import { PluginTaskError, type PluginTask } from '../../src/core/plugin-task.ts';

// The host rotates activation on every switch, including a return to the same room.
const identity = ['workspace', 'room', 'comparison', 'plugin', 'version', 'instance', 'activation'] as const;
type Target = Record<typeof identity[number], string>;
type Host = {
  current(): Target;
  signal: AbortSignal;
  task: PluginTask;
  readCount(signal: AbortSignal, approved: Readonly<Target>, task: PluginTask): Promise<number>;
};
const deniedRequests = [
  'file-read', 'workspace-write', 'network', 'process', 'control', 'relay', 'agent', 'other-room',
] as const;
type Stop = 'stale' | 'denied' | 'revoked' | 'deadline' | 'failed' | 'limit' | 'completed';
type Event = Stop | 'read' | 'saved';
type Dispatch = (op: number, task: PluginTask) => Promise<number | Stop>;

// Internal transport. Only the host supplies dispatch. In tests a separate trusted
// dispatcher can exercise the observers using the very same Wasm request.
export async function driveGuest(
  code: Uint8Array, parent: PluginTask, dispatch: Dispatch, matches: () => boolean,
): Promise<Stop> {
  const control = new AbortController();
  const task = parent.fork(control.signal, 2000);
  const { signal } = task;
  const failure = (error: unknown) => error instanceof PluginTaskError ? error.code : 'failed';
  try { task.check(); } catch (error) { return failure(error); }
  const worker = new Worker(new URL('./counter-worker.mjs', import.meta.url), {
    workerData: code, env: {}, execArgv: [],
  });
  let operations = 0;
  try {
    return await new Promise<Stop>(resolve => {
      function stop(result: Stop) {
        if (control.signal.aborted) return;
        signal.removeEventListener('abort', revoke);
        control.abort();
        resolve(result);
      }
      const revoke = () => stop(signal.reason?.name === 'TimeoutError' ? 'deadline' : 'revoked');
      signal.addEventListener('abort', revoke, { once: true });
      worker.once('error', () => stop('failed'));
      worker.once('exit', () => stop('failed'));
      worker.on('message', async (op: number) => {
        if (control.signal.aborted) return;
        try {
          task.check();
          if (op === 0) return stop('completed');
          // A larger root budget must not relax the Wasm sample's local cap.
          if (++operations > 3) return stop('limit');
          task.enter();
          const reply = await dispatch(op, task);
          task.check();
          if (typeof reply !== 'number') return stop(reply);
          // An activation can change in the microtask gap after dispatch.
          if (!matches()) return stop('stale');
          worker.postMessage(reply);
        } catch (error) {
          stop(failure(error));
        }
      });
    });
  } finally {
    await worker.terminate();
  }
}

// Experiment only. The host approves a single run against one live comparison.
// Input is decoded data. No package resolution, install hooks or plugin JS.
export function approveCounter(manifest: unknown, host: Host) {
  if (!manifest || typeof manifest !== 'object' || Reflect.ownKeys(manifest).length !== 2 ||
      Object.getOwnPropertyDescriptor(manifest, 'format')?.value !== 'wasm') throw Error('invalid package');
  const source: unknown = Object.getOwnPropertyDescriptor(manifest, 'code')?.value;
  if (!(source instanceof Uint8Array) || source.byteLength > 4096) throw Error('invalid package');
  const code = new Uint8Array(source);
  const current = host.current();
  const target = Object.freeze(Object.fromEntries(identity.map(key => [key, current[key]])) as Target);
  if (identity.some(key => typeof target[key] !== 'string' || !target[key])) throw Error('invalid target');
  const readCount = host.readCount.bind(host);
  const parent = host.task;
  const events: Event[] = [];
  let denial: typeof deniedRequests[number] | 'missing-count' | 'unknown' | undefined;
  const control = new AbortController();
  let used = false;
  let last: number | undefined;
  let stored: number | undefined;
  function matches() {
    try {
      const live = host.current();
      return identity.every(key => live[key] === target[key]) && !control.signal.aborted;
    } catch {
      return false;
    }
  }
  function revoke() {
    if (control.signal.aborted) return;
    host.signal.removeEventListener('abort', revoke);
    stored = last = undefined;
    events.push('revoked');
    control.abort();
  }
  if (host.signal.aborted) revoke();
  else host.signal.addEventListener('abort', revoke, { once: true });

  async function dispatch(op: number, task: PluginTask): Promise<number | Stop> {
    if (!matches()) return 'stale';
    task.check();
    if (op === 1) {
      const count = await readCount(task.signal, target, task);
      task.check();
      if (!matches()) return 'stale';
      if (!Number.isInteger(count) || count < 0 || count > 0x7fffffff) return 'failed';
      events.push('read');
      return last = count;
    }
    if (op === 2 && last !== undefined) {
      events.push('saved');
      return stored = last;
    }
    denial = op === 2 ? 'missing-count' : deniedRequests[op - 3] ?? 'unknown';
    return 'denied';
  }

  return {
    revoke,
    get stored() {
      if (stored !== undefined && (parent.signal.aborted || performance.now() >= parent.deadline || !matches())) revoke();
      return stored;
    },
    get audit() {
      return Object.freeze({ ...target, source: 'wasm.step', denial, events: Object.freeze([...events]) });
    },
    async run() {
      if (control.signal.aborted) return 'revoked';
      if (used) return 'used';
      used = true;
      let result: Stop;
      try {
        result = matches() ? await driveGuest(code, parent.fork(control.signal), dispatch, matches) : 'stale';
        // Worker termination itself is asynchronous. Check the parent again.
        parent.check();
        if (result === 'completed' && !matches()) result = 'stale';
      } catch (error) {
        result = error instanceof PluginTaskError ? error.code : 'failed';
      }
      if (control.signal.aborted) return 'revoked';
      last = undefined;
      if (result === 'stale' || result === 'revoked' || result === 'deadline') stored = undefined;
      events.push(result);
      if (stored === undefined) host.signal.removeEventListener('abort', revoke);
      return result;
    },
  };
}
