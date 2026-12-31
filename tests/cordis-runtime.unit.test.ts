import { afterEach, expect, it, vi } from 'vitest';
import { Context, openScope, grantCounter, createPreview } from '../experiments/cordis/runtime.js';
import { countBadge, defaultProvider, divergenceFirst } from '../experiments/cordis/comparison.js';

const counts = { consensus: 1, divergences: 2 };
const root = new Context();
afterEach(async () => {
  vi.useRealTimers();
  expect(root.registry.size).toBe(0);
});

it('counts one delivery per event across disable, re-enable, unload and reinstall in plain Cordis', async () => {
  const delivered = vi.fn();
  const started = vi.fn();
  const stopped = vi.fn();
  const enable = () => root.plugin(ctx => { ctx.provide('counterEnabled', {}); });
  const install = () => root.inject(['counterEnabled'], function counterPlugin(ctx) {
    started();
    ctx.events.on('counter-tick', delivered);
    ctx.effect(() => stopped);
  });
  function tick(starts: number, calls: number, stops: number) {
    root.events.emit('counter-tick');
    expect(started).toHaveBeenCalledTimes(starts);
    expect(delivered).toHaveBeenCalledTimes(calls);
    expect(stopped).toHaveBeenCalledTimes(stops);
  }

  let counter = await install();
  let gate: Awaited<ReturnType<typeof enable>> | undefined;
  try {
    tick(0, 0, 0); // Registered, waiting for the enabling service.
    gate = await enable();
    await counter.await();
    tick(1, 1, 0);
    tick(1, 2, 0);
    await gate.dispose(); // Disable without uninstalling the plugin.
    await counter.await();
    tick(1, 2, 1);
    gate = await enable();
    await counter.await();
    tick(2, 3, 1);
    await counter.dispose();
    tick(2, 3, 2);
    counter = await install();
    tick(3, 4, 2);
  } finally {
    await counter.dispose();
    await gate?.dispose();
  }
  tick(3, 4, 3);
});

it('contains registrations to their owning scope and honors an explicit replacement mask', async () => {
  const global = await openScope(root, 'global');
  try {
    const a = await global.child('a');
    const b = await global.child('b');
    await global.useDefault(defaultProvider);
    await a.useBadge(countBadge);
    expect((await b.present(counts)).view.badge).toBeUndefined();
    await global.replace([divergenceFirst]);
    const masked = await b.child('masked', ['comparisonOverride']);
    expect((await masked.present(counts)).trace.steps).toEqual(['default@1']);
    expect((await b.present(counts)).trace.steps).toEqual(['A@1']);
    await global.replace([]);
    expect((await b.present(counts)).trace.steps).toEqual(['default@1']);
  } finally {
    await global.dispose();
  }
});

it('leaves circular services inactive without hanging startup or disposal', async () => {
  const scope = await openScope(root, 'global');
  const starts = vi.fn();
  try {
    await scope.ctx.inject(['right'], ctx => { starts(); ctx.provide('left', {}); });
    await scope.ctx.inject(['left'], ctx => { starts(); ctx.provide('right', {}); });
    expect(starts).not.toHaveBeenCalled();
    expect(scope.ctx.get('right')).toBeUndefined();
    expect(scope.ctx.get('left')).toBeUndefined();
  } finally {
    await scope.dispose();
  }
});

it('rejects duplicate registrations even while pending and allows remount after disposal', async () => {
  const scope = await openScope(root, 'global');
  try {
    const badge = await scope.useBadge(countBadge);
    const pendingSize = root.registry.size;
    await expect(scope.useBadge(countBadge).then(() => 'accepted')).rejects.toThrow(/already registered/);
    expect(root.registry.size).toBe(pendingSize);
    await scope.useDefault(defaultProvider);
    await badge.await();
    const activeSize = root.registry.size;
    await expect(scope.useDefault(defaultProvider)).rejects.toThrow(/already registered/);
    expect(root.registry.size).toBe(activeSize);
    await badge.dispose();
    await scope.useBadge(countBadge);
    expect((await scope.present(counts)).view.badge).toBe(2);
  } finally {
    await scope.dispose();
  }
});

it('unloads 100 scope trees without leaking callbacks, timers, services or pending calls', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const listener = vi.fn();
  const timers = vi.getTimerCount();
  for (let i = 1; i <= 100; i++) {
    const global = await openScope(root, 'global');
    const room = await global.child('room');
    let running = 0;
    await global.useDefault(defaultProvider);
    await room.replace([{ ...divergenceFirst, async render(input, signal) {
      running++;
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      running--;
      return divergenceFirst.render(input, signal);
    } }]);
    await room.ctx.plugin(ctx => {
      ctx.events.on('probe', listener);
      ctx.effect(() => {
        const timer = setInterval(listener, 5000);
        return () => clearInterval(timer);
      });
    });
    root.events.emit('probe');
    expect(listener).toHaveBeenCalledTimes(i);
    const pending = room.present(counts);
    expect(running).toBe(1);
    await global.dispose();
    const result = await pending;
    expect(result.trace.reason).toBe('aborted');
    expect(running).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(result.view.order[0]).toBe('consensus');
    root.events.emit('probe');
    expect(listener).toHaveBeenCalledTimes(i);
    expect(room.ctx.get('comparisonOverride')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(timers);
    expect(root.registry.size).toBe(0);
  }
});

it('never publishes an old result after changing plugins and switching between live rooms', async () => {
  const global = await openScope(root, 'global');
  try {
    await global.useDefault(defaultProvider);
    const a = await global.child('a'), b = await global.child('b');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await a.replace([{ ...divergenceFirst, async render(input, signal) {
      await gate; // Simulate an uncooperative, late plugin.
      return divergenceFirst.render(input, signal);
    } }]);
    await b.useBadge(countBadge);
    const publish = vi.fn();
    const display = createPreview(publish);
    const pending = display(a, counts);
    await a.replace([{ ...divergenceFirst, version: '2' }]);
    await display(b, counts);
    expect(publish).toHaveBeenCalledWith({ order: ['consensus', 'divergences'], badge: 2 });
    release();
    const trace = await pending;
    expect(trace.steps).toEqual(['A@1']);
    expect(trace.reason).toBe('aborted');
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await display(a, counts)).steps).toEqual(['A@2']);
  } finally {
    await global.dispose();
  }
});

it('uses Cordis to suspend and resume B when the default provider disappears', async () => {
  const scope = await openScope(root, 'global');
  try {
    const run = vi.fn(countBadge.run);
    const badge = await scope.useBadge({ ...countBadge, run });
    expect(scope.ctx.get('comparisonBadge')).toBeUndefined();
    const base = await scope.useDefault(defaultProvider);
    await badge.await();
    expect((await scope.present(counts)).trace.steps).toEqual(['B@1', 'default@1']);
    await scope.replace([divergenceFirst]);
    const combined = await scope.present(counts);
    expect(combined.trace.steps).toEqual(['B@1', 'A@1']);
    expect(combined.view).toEqual({ order: ['divergences', 'consensus'], badge: 2 });
    await scope.replace([]);
    expect((await scope.present(counts)).trace.steps).toEqual(['B@1', 'default@1']);
    await base.dispose();
    await badge.await();
    expect(scope.ctx.get('comparisonBadge')).toBeUndefined();
    const fallback = await scope.present(counts);
    expect(fallback.trace.reason).toBe('missing-provider');
    expect(fallback.view).toEqual({ order: ['consensus', 'divergences'] });
    expect(run).toHaveBeenCalledTimes(3);
    await scope.useDefault(defaultProvider);
    await badge.await();
    const restored = await scope.present(counts);
    expect(restored.trace.steps).toEqual(['B@1', 'default@1']);
    expect(restored.view.badge).toBe(2);
    expect(run).toHaveBeenCalledTimes(4);
  } finally {
    await scope.dispose();
  }
});

it('keeps the last selection on conflict and resolves an explicit choice in either order', async () => {
  const scope = await openScope(root, 'global');
  try {
    await scope.useDefault(defaultProvider);
    const alternative = { ...defaultProvider, id: 'other', render: vi.fn(defaultProvider.render) };
    const a = { ...divergenceFirst, render: vi.fn(divergenceFirst.render) };
    for (const pair of [[alternative, a], [a, alternative]]) {
      await scope.replace([alternative]);
      await expect(scope.replace(pair)).rejects.toThrow(/conflict/);
      const original = await scope.present(counts);
      expect(original.trace.steps).toEqual(['other@1']);
      expect(original.view.order[0]).toBe('consensus');
      await scope.replace(pair, 'A');
      const switched = await scope.present(counts);
      expect(switched.trace.steps).toEqual(['A@1']);
      expect(switched.view.order[0]).toBe('divergences');
    }
    expect(alternative.render).toHaveBeenCalledTimes(2);
    expect(a.render).toHaveBeenCalledTimes(2);
  } finally {
    await scope.dispose();
  }
});

it('inherits, overrides and masks services across workspaces, rooms, agents and a custom layer', async () => {
  const global = await openScope(root, 'global');
  try {
    await global.useDefault(defaultProvider);
    await global.useBadge(countBadge);
    const paths = new Set<string>();
    for (const w of ['w1', 'w2']) {
      const workspace = await global.child(w);
      for (const r of ['r1', 'r2']) {
        const room = await workspace.child(r);
        const active = w === 'w1' && r === 'r1';
        if (active) await room.replace([divergenceFirst]);
        const group = await room.child('group');
        for (const a of ['alpha', 'beta']) {
          const agent = await group.child(a, a === 'beta' ? ['comparisonBadge'] : []);
          const { view, trace } = await agent.present(counts);
          paths.add(trace.scope);
          expect(trace.scope).toBe(['global', w, r, 'group', a].join('/'));
          expect(view.order[0]).toBe(active ? 'divergences' : 'consensus');
          expect(view.badge).toBe(a === 'alpha' ? 2 : undefined);
        }
      }
    }
    expect(paths.size).toBe(8);
  } finally {
    await global.dispose();
  }
});

it('rolls back every fiber after a partial grant fails without revoking a live grant', async () => {
  const global = await openScope(root, 'global');
  try {
    const a = await global.child('a'), b = await global.child('b');
    const original = await grantCounter([b]);
    expect(b.ctx.get('sharedCounter').next()).toBe(1);
    const size = root.registry.size;
    await expect(grantCounter([a, b])).rejects.toThrow();
    expect(root.registry.size).toBe(size);
    expect(a.ctx.get('sharedCounter')).toBeUndefined();
    expect(b.ctx.get('sharedCounter').next()).toBe(2);
    await original.revoke();
  } finally {
    await global.dispose();
  }
});

it('revokes captured counter references and never exposes a shared counter to a third room', async () => {
  const global = await openScope(root, 'global');
  try {
    const a = await global.child('a'), b = await global.child('b'), c = await global.child('c');
    const shared = await grantCounter([a, b]);
    const held = a.ctx.get('sharedCounter');
    expect(held.next()).toBe(1);
    const first = await a.child('alpha'), second = await b.child('alpha');
    await grantCounter([first]);
    await grantCounter([second]);
    expect(first.ctx.get('sharedCounter').next()).toBe(1);
    expect(b.ctx.get('sharedCounter').next()).toBe(2);
    expect(second.ctx.get('sharedCounter').next()).toBe(1);
    expect(first.ctx.get('sharedCounter').next()).toBe(2);
    expect(held.next()).toBe(3);
    expect(c.ctx.get('sharedCounter')).toBeUndefined();
    await shared.revoke();
    expect(() => held.next()).toThrow(/revoked/);
    expect(b.ctx.get('sharedCounter')).toBeUndefined();
    const privateCounter = await grantCounter([a]);
    expect(a.ctx.get('sharedCounter').next()).toBe(1);
    await privateCounter.revoke();
  } finally {
    await global.dispose();
  }
});
