import { expect, it, vi } from 'vitest';
import { createPluginTask } from '../src/core/plugin-task.js';
import {
  countBadge, defaultProvider, divergenceFirst, present,
  type Middleware, type Provider, type View,
} from '../experiments/cordis/comparison.js';

const options = { scope: 'workspace/room' };
const counts = Object.freeze({ consensus: 1, divergences: 2 });
const original: View = { order: ['consensus', 'divergences'] };
const reversed: View = { order: ['divergences', 'consensus'] };

it('applies A and B independently and records entry order and per-call identity', async () => {
  const ids = new Set<string>();
  for (const [provider, chain, expected, steps] of [
    [defaultProvider, [], original, ['default@1']],
    [divergenceFirst, [], reversed, ['A@1']],
    [defaultProvider, [countBadge], { ...original, badge: 2 }, ['B@1', 'default@1']],
    [divergenceFirst, [countBadge], { ...reversed, badge: 2 }, ['B@1', 'A@1']],
  ] as const) {
    const { view, trace } = await present(counts, provider, chain, options);
    expect(view).toEqual(expected);
    expect(trace).toMatchObject({ scope: options.scope, steps });
    expect(trace.reason).toBeUndefined();
    expect(trace.failedStep).toBeUndefined();
    expect(trace.elapsedMs).toBeGreaterThanOrEqual(0);
    ids.add(trace.id);
  }
  expect(ids.size).toBe(4);
});

it('only exposes a frozen projection of counts and omits empty sections', async () => {
  const input = { consensus: 1, divergences: 0, text: 'private' };
  const render = vi.fn(defaultProvider.render);
  const result = await present(input, { ...defaultProvider, render }, [countBadge], options);
  expect(render.mock.calls[0]?.[0]).toEqual({ consensus: 1, divergences: 0 });
  expect(Object.isFrozen(render.mock.calls[0]?.[0])).toBe(true);
  expect(result.view).toEqual({ order: ['consensus'] });
  expect(JSON.stringify(result)).not.toContain('private');
  expect(input).toEqual({ consensus: 1, divergences: 0, text: 'private' });
});

it('returns a clean original view for malformed results, incomplete orders and forged counts', async () => {
  for (const value of [
    null, { order: ['consensus'] }, { order: ['consensus', 'consensus'] },
    { order: ['consensus', 'text'] }, { ...reversed, badge: 3 }, { ...reversed, text: 'private' },
  ]) {
    const provider = { ...divergenceFirst, render: () => value as View };
    const result = await present(counts, provider, [], options);
    expect(result.view).toEqual(original);
    expect(result.trace.reason).toBe('invalid-view');
    expect(result.trace.failedStep).toBe('A@1');
  }
});

it('rejects a duplicate next even when middleware swallows the error', async () => {
  const render = vi.fn(divergenceFirst.render);
  const bad: Middleware = { ...countBadge, async run(_, next) {
    const first = await next();
    try { await next(); } catch { /* ignore */ }
    return first;
  } };
  const { trace, view } = await present(counts, { ...divergenceFirst, render }, [bad], options);
  expect(render).toHaveBeenCalledTimes(1);
  expect(trace.reason).toBe('duplicate-next');
  expect(trace.failedStep).toBe('B@1');
  expect(view).toEqual(original);
});

it('never includes plugin exception data in the trace', async () => {
  const bad: Provider = { ...divergenceFirst, render() { throw new Error('private'); } };
  const result = await present(counts, bad, [countBadge], options);
  expect(result.trace.reason).toBe('plugin-error');
  expect(result.trace.failedStep).toBe('A@1');
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result.view).toEqual(original);
});

it('identifies the first failing step even when B fails after awaiting A', async () => {
  const outer: Middleware = { ...countBadge, version: '2', async run(_, next) {
    await next();
    throw new Error('outer');
  } };
  const inner: Provider = { ...divergenceFirst, async render() { throw new Error('inner'); } };
  for (const [provider, failedStep] of [[divergenceFirst, 'B@2'], [inner, 'A@1']] as const) {
    const result = await present(counts, provider, [outer], options);
    expect(result.trace).toMatchObject({ steps: ['B@2', 'A@1'], reason: 'plugin-error', failedStep });
    expect(result.view).toEqual(original);
  }
});

it('contains a delayed rejection even when the middleware did not await next', async () => {
  let fail!: () => void;
  const render = vi.fn(() => new Promise<View>((_, reject) => { fail = () => reject(new Error('late')); }));
  const outer: Middleware = { ...countBadge, async run(_, next) { void next(); return original; } };
  const result = await present(counts, { ...divergenceFirst, render }, [outer], options);
  expect(render).toHaveBeenCalledTimes(1);
  fail();
  await new Promise(resolve => setImmediate(resolve));
  expect(result.trace.reason).toBeUndefined();
  expect(result.trace.failedStep).toBeUndefined();
  expect(result.view).toEqual(original);
});

it.each(['return', 'throw'])('cancels detached work on middleware %s without rewriting the trace', async mode => {
  vi.useFakeTimers();
  try {
    const parent = new AbortController();
    const cleanup = vi.fn();
    const provider: Provider = { ...divergenceFirst, render(_, signal) {
      return new Promise<View>((_, reject) => {
        const timer = setInterval(() => {}, 50);
        signal.addEventListener('abort', () => {
          clearInterval(timer);
          cleanup();
          reject(new Error('detached work stopped'));
        });
      });
    } };
    const outer: Middleware = { ...countBadge, async run(_, next) {
      void next();
      if (mode === 'throw') throw new Error('outer');
      return reversed;
    } };
    const { trace, view } = await present(counts, provider, [outer], { ...options, signal: parent.signal });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    parent.abort();
    await vi.advanceTimersByTimeAsync(1001);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(view).toEqual(mode === 'throw' ? original : reversed);
    expect(trace.reason).toBe(mode === 'throw' ? 'plugin-error' : undefined);
    expect(trace.failedStep).toBe(mode === 'throw' ? 'B@1' : undefined);
  } finally {
    vi.useRealTimers();
  }
});

it('does not signal cancellation to a normally completed chain', async () => {
  const cleanup = vi.fn();
  const provider: Provider = { ...defaultProvider, render(_, signal) {
    signal.addEventListener('abort', cleanup);
    return original;
  } };
  await present(counts, provider, [countBadge], options);
  expect(cleanup).not.toHaveBeenCalled();
});

it('does not expose raw host data sent in place of a count', async () => {
  const input = { consensus: 1, divergences: ['private'] as unknown as number };
  const render = vi.fn(defaultProvider.render);
  await expect(present(input, { ...defaultProvider, render }, [], options)).rejects.toThrow('invalid counts');
  expect(render).not.toHaveBeenCalled();
});

it('retains downstream failures even if an outer middleware tries to recover', async () => {
  const bad: Provider = { ...divergenceFirst, render() { throw new Error('private'); } };
  const outer: Middleware = { ...countBadge, async run(_, next) {
    await next().catch(() => original);
    return reversed;
  } };
  const result = await present(counts, bad, [outer], options);
  expect(result.trace.reason).toBe('plugin-error');
  expect(result.view).toEqual(original);
});

it('keeps the original chain and functions across an asynchronous update', async () => {
  const provider = { ...divergenceFirst };
  const badge = { ...countBadge };
  const chain: Middleware[] = [
    { id: 'pause', version: '1', async run(_, next) { await Promise.resolve(); return next(); } },
    badge,
  ];
  const pending = present(counts, provider, chain, options);
  chain.length = 0;
  Object.assign(provider, { version: '2', render: defaultProvider.render });
  Object.assign(badge, { version: '2', run: async () => original });
  const result = await pending;
  expect(result.view).toEqual({ ...reversed, badge: 2 });
  expect(result.trace.steps).toEqual(['pause@1', 'B@1', 'A@1']);
});

it('charges the whole display chain before dispatch and cannot retry on an exhausted task', async () => {
  const task = createPluginTask(new AbortController().signal, 1, 1000);
  const render = vi.fn(divergenceFirst.render);
  const first = await present(counts, { ...divergenceFirst, render }, [countBadge], { ...options, task });
  expect(first.view).toEqual(original);
  expect(first.trace).toMatchObject({ reason: 'limit', steps: ['B@1'] });
  const retry = await present(counts, { ...divergenceFirst, render }, [], { ...options, task });
  expect(retry.trace).toMatchObject({ reason: 'limit', steps: [] });
  expect(render).not.toHaveBeenCalled();
});

it('falls back on timeout and prevents late middleware from entering the provider', async () => {
  vi.useFakeTimers();
  try {
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const slow: Middleware = { ...countBadge, async run(_, next) { await gate; return next(); } };
    const render = vi.fn(divergenceFirst.render);
    const pending = present(counts, { ...divergenceFirst, render }, [slow], { ...options, timeoutMs: 5 });
    await vi.advanceTimersByTimeAsync(5);
    const result = await pending;
    expect(result.view).toEqual(original);
    expect(result.trace.reason).toBe('timeout');
    resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(render).not.toHaveBeenCalled();
    expect(result.trace.steps).toEqual(['B@1']);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('stops before or during a call when the scope is revoked', async () => {
  const controller = new AbortController();
  const opts = { ...options, signal: controller.signal };
  const provider = { ...divergenceFirst, render: () => new Promise<View>(() => {}) };
  const pending = present(counts, provider, [], opts);
  controller.abort();
  const result = await pending;
  expect(result.trace.reason).toBe('aborted');
  expect(result.view).toEqual(original);
  const stopped = await present(counts, provider, [], opts);
  expect(stopped.trace.steps).toEqual([]);
  expect(stopped.trace.reason).toBe('aborted');
});

it.each(['aborted', 'timeout'] as const)('notifies the chain of %s for cooperative cleanup', async reason => {
  vi.useFakeTimers();
  try {
    const stopped: string[] = [];
    const controller = new AbortController();
    let outerSignal: AbortSignal | undefined;
    const outer: Middleware = { ...countBadge, async run(_, next, signal) {
      outerSignal = signal;
      signal.addEventListener('abort', () => stopped.push('B'));
      return next();
    } };
    const provider: Provider = { ...divergenceFirst, render(_, signal) {
      return new Promise<View>(resolve => {
        if (signal !== outerSignal) throw new Error('expected shared signal');
        signal.addEventListener('abort', () => {
          stopped.push('A');
          resolve(reversed);
        });
      });
    } };
    const pending = present(counts, provider, [outer], { ...options, signal: controller.signal, timeoutMs: 10 });
    if (reason === 'aborted') controller.abort();
    else await vi.advanceTimersByTimeAsync(10);
    const result = await pending;
    expect(result.trace.reason).toBe(reason);
    expect(result.trace.failedStep).toBeUndefined();
    expect(result.view).toEqual(original);
    expect(stopped).toEqual(['B', 'A']);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
