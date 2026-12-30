import { Worker } from 'node:worker_threads';

// The host rotates activation on every switch, including a return to the same room.
const identity = ['workspace', 'room', 'comparison', 'plugin', 'version', 'instance', 'activation'] as const;
type Target = Record<typeof identity[number], string>;
type Host = {
  current(): Target;
  signal: AbortSignal;
  readCount(signal: AbortSignal, approved: Readonly<Target>): Promise<number>;
};
const deniedRequests = [
  'file-read', 'workspace-write', 'network', 'process', 'control', 'relay', 'agent', 'other-room',
] as const;
type Stop = 'stale' | 'denied' | 'revoked' | 'deadline' | 'failed' | 'limit' | 'completed';
type Event = Stop | 'read' | 'saved';
type Dispatch = (op: number, signal: AbortSignal, until: number) => Promise<number | Stop>;

// Internal transport. Only the host supplies dispatch. In tests a separate trusted
// dispatcher can exercise the observers using the very same Wasm request.
export async function driveGuest(
  code: Uint8Array, signal: AbortSignal, dispatch: Dispatch, matches: () => boolean,
): Promise<Stop> {
  if (signal.aborted) return 'revoked';
  const until = performance.now() + 2000;
  const worker = new Worker(new URL('./counter-worker.mjs', import.meta.url), {
    workerData: code, env: {}, execArgv: [],
  });
  const task = new AbortController();
  let calls = 0;
  try {
    return await new Promise<Stop>(resolve => {
      function stop(result: Stop) {
        if (task.signal.aborted) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', revoke);
        task.abort();
        resolve(result);
      }
      const revoke = () => stop('revoked');
      const timer = setTimeout(() => stop('deadline'), Math.max(0, until - performance.now()));
      signal.addEventListener('abort', revoke, { once: true });
      worker.once('error', () => stop('failed'));
      worker.once('exit', () => stop('failed'));
      worker.on('message', async (op: number) => {
        if (task.signal.aborted) return;
        if (performance.now() >= until) return stop('deadline');
        if (op === 0) return stop('completed');
        if (++calls > 3) return stop('limit');
        try {
          const reply = await dispatch(op, task.signal, until);
          if (task.signal.aborted) return;
          if (typeof reply !== 'number') return stop(reply);
          // An activation can change in the microtask gap after dispatch.
          if (!matches()) return stop('stale');
          if (performance.now() >= until) return stop('deadline');
          worker.postMessage(reply);
        } catch {
          stop('failed');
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

  async function dispatch(op: number, signal: AbortSignal, until: number): Promise<number | Stop> {
    if (!matches()) return 'stale';
    if (performance.now() >= until) return 'deadline';
    if (op === 1) {
      const count = await readCount(signal, target);
      if (signal.aborted) return 'revoked';
      if (!matches()) return 'stale';
      if (performance.now() >= until) return 'deadline';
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
      if (stored !== undefined && !matches()) revoke();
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
        result = matches() ? await driveGuest(code, control.signal, dispatch, matches) : 'stale';
        if (result === 'completed' && !matches()) result = 'stale';
      } catch {
        result = 'failed';
      }
      if (control.signal.aborted) return 'revoked';
      last = undefined;
      if (result === 'stale') stored = undefined;
      events.push(result);
      if (stored === undefined) host.signal.removeEventListener('abort', revoke);
      return result;
    },
  };
}
