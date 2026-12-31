import { randomUUID } from 'node:crypto';
import { PluginTaskError, type PluginTask } from '../../src/core/plugin-task.ts';

export type Counts = { readonly consensus: number, readonly divergences: number };
export type View = { order: readonly (keyof Counts)[], badge?: number };
export type Provider = {
  id: string, version: string, render: (counts: Counts, signal: AbortSignal) => View | Promise<View>,
};
export type Middleware = {
  id: string, version: string, run: (counts: Counts, next: () => Promise<View>, signal: AbortSignal) => Promise<View>,
};
type Options = { scope: string, signal?: AbortSignal, timeoutMs?: number, task?: PluginTask };
type Failure = 'duplicate-next' | 'invalid-view' | 'plugin-error' | 'limit';
type Interruption = 'timeout' | 'aborted';
type Trace = {
  scope: string, id: string, steps: string[], elapsedMs: number, reason?: Failure | Interruption, failedStep?: string,
};

const blocks = ['consensus', 'divergences'] as const;
const plain = (counts: Counts): View => ({ order: blocks.filter(key => counts[key] > 0) });
export const defaultProvider: Provider = { id: 'default', version: '1', render: plain };
export const divergenceFirst: Provider = {
  id: 'A', version: '1', render: counts => ({ order: [...plain(counts).order].reverse() }),
};
export const countBadge: Middleware = {
  id: 'B', version: '1',
  async run(counts, next) {
    const view = await next();
    return counts.divergences ? { ...view, badge: counts.divergences } : view;
  },
};

function validate(view: View, counts: Counts): View | undefined {
  if (!view || typeof view !== 'object' || Reflect.ownKeys(view).some(k => k !== 'order' && k !== 'badge')) return;
  const { order, badge } = view;
  const expected = plain(counts).order;
  if (!Array.isArray(order) || order.length !== expected.length) return;
  const copy = [...order];
  if (copy.length !== expected.length || !expected.every(key => copy.includes(key))) return;
  if (badge !== undefined && badge !== counts.divergences) return;
  return badge === undefined ? { order: copy } : { order: copy, badge };
}

export async function present(counts: Counts, provider: Provider, middleware: readonly Middleware[], options: Options) {
  const started = performance.now();
  const { scope, task, timeoutMs = 1000 } = options;
  const signal = task && options.signal ? AbortSignal.any([task.signal, options.signal]) : task?.signal ?? options.signal;
  const input = Object.freeze({ consensus: counts.consensus, divergences: counts.divergences });
  if (!blocks.every(key => Number.isSafeInteger(input[key]) && input[key] >= 0)) throw new TypeError('invalid counts');
  const trace: Trace = { scope, id: randomUUID(), steps: [], elapsedMs: 0 };
  // Keep this call on the same version if a registration is replaced while it awaits next().
  const chain = middleware.map(({ id, version, run }) => ({ name: id + '@' + version, run }));
  const { id, version, render } = provider;
  const controller = new AbortController();
  let closed = false;
  let active = 0;

  async function dispatch(index: number): Promise<View> {
    if (closed || trace.reason) return plain(input);
    const step = chain[index];
    const name = step?.name ?? id + '@' + version;
    function fail(reason: Failure | Interruption) {
      if (!closed && !trace.reason) {
        trace.reason = reason;
        trace.failedStep = name;
      }
      return plain(input);
    }
    let called = false;
    const next = async () => {
      if (closed) return plain(input);
      if (called) return fail('duplicate-next');
      called = true;
      return dispatch(index + 1);
    };
    active++;
    try {
      task?.enter();
      trace.steps.push(name);
      const output = await (step ? step.run(input, next, controller.signal) : render(input, controller.signal));
      task?.check();
      if (closed || trace.reason) return plain(input);
      return validate(output, input) ?? fail('invalid-view');
    } catch (error) {
      if (error instanceof PluginTaskError) {
        return fail(error.code === 'limit' ? 'limit' : error.code === 'deadline' ? 'timeout' : 'aborted');
      }
      return fail('plugin-error');
    } finally {
      active--;
    }
  }

  let stop!: (reason: Interruption) => void;
  const interrupted = new Promise<View>(resolve => {
    stop = reason => {
      trace.reason ??= reason;
      controller.abort(reason);
      resolve(plain(input));
    };
  });
  const abort = () => stop(signal?.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted');
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  try {
    const result = await Promise.race([dispatch(0), interrupted]);
    return { view: trace.reason ? plain(input) : result, trace };
  } finally {
    closed = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    // An outer middleware may have returned without awaiting next().
    if (active && !controller.signal.aborted) controller.abort('closed');
    trace.elapsedMs = performance.now() - started;
  }
}
