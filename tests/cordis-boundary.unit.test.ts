import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import { Context, openScope } from '../experiments/cordis/runtime.js';
import { approveCounter, driveGuest } from '../experiments/cordis/boundary.js';
import { comparisonFixture } from '../scripts/cordis-fixture.js';
import { createPluginTask, type PluginTask } from '../src/core/plugin-task.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import type { ReplyComparison } from '../src/core/types.js';
import { startWebServer } from '../src/web/server.js';

// A real, import-free Wasm module exporting step(index: i32, last: i32) -> i32.
// Only these small fixtures use one-byte section sizes and signed constants.
function program(...body: number[]) {
  const code = [0, ...body, 0x0b];
  if (code.length > 125) throw Error('fixture too large');
  return Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    1, 7, 1, 0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    3, 2, 1, 0,
    7, 8, 1, 4, 115, 116, 101, 112, 0, 0,
    10, code.length + 2, 1, code.length, ...code,
  ]);
}

const read = 1;
const save = 2;
function steps(...ops: number[]) {
  // if (index == i) return op; ... return 0
  return program(...ops.flatMap((op, i) => [0x20, 0, 0x41, i, 0x46, 0x04, 0x40, 0x41, op, 0x0f, 0x0b]), 0x41, 0);
}

const target = {
  workspace: 'w', room: 'a', comparison: 'c', plugin: 'counter', version: '1', instance: 'one', activation: 'initial',
};
const rootTask = () => createPluginTask(new AbortController().signal, 3, 10_000);
function setup(code = steps(read, save), readCount = vi.fn(async (_signal: AbortSignal) => 7)) {
  const current = { ...target };
  const control = new AbortController();
  const grant = approveCounter({ format: 'wasm', code }, {
    current: () => current, signal: control.signal, task: rootTask(), readCount,
  });
  return { grant, current, control, readCount };
}

afterEach(() => { vi.restoreAllMocks(); });

it('projects the count of an existing room A comparison without new analysis or journal writes', async () => {
  const app = await comparisonFixture();
  const scope = await openScope(new Context(), 'w/a');
  try {
    const response = await app.post('compare-replies', { sessionId: 'a', replyToSeq: 1, messageSeqs: [2, 3] });
    expect(response.status).toBe(200);
    const { comparison } = await response.json() as { comparison: ReplyComparison };
    const journal = app.store.loadSession('a')!.messages;
    const active = { ...target, comparison: comparison.key };
    const grant = approveCounter({ format: 'wasm', code: steps(read, save) }, {
      current: () => active, signal: scope.signal, task: rootTask(),
      async readCount(_signal, approved) {
        if (approved.room !== 'a' || approved.comparison !== comparison.key) throw Error('unapproved');
        return comparison.divergences.length;
      },
    });
    expect(await grant.run()).toBe('completed');
    expect(grant.stored).toBe(2);
    expect(JSON.stringify(grant.audit)).not.toContain(comparison.consensus[0]);
    expect(app.calls).toHaveLength(1);
    expect(app.store.loadSession('a')!.messages).toEqual(journal);
  } finally {
    await scope.dispose();
    await app.close();
  }
});

it('pins the approved bytes and count to one disposable instance and one run', async () => {
  const code = steps(read, save);
  const { grant, readCount } = setup(code);
  code.fill(0);
  const sibling = setup();
  const first = grant.run();
  expect(await grant.run()).toBe('used');
  expect(await first).toBe('completed');
  expect(readCount).toHaveBeenCalledOnce();
  expect(readCount).toHaveBeenCalledWith(expect.any(AbortSignal), target, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(grant.stored).toBe(7);
  expect(sibling.grant.stored).toBeUndefined();
  expect(await grant.run()).toBe('used');
  grant.revoke();
  expect(grant.stored).toBeUndefined();
  expect(grant.audit).toMatchObject({ ...target, events: ['read', 'saved', 'completed', 'revoked'] });
});

it.each(Object.keys(target) as (keyof typeof target)[])('rejects a changed %s before use', async key => {
  const { grant, current, readCount } = setup();
  current[key] += '-changed';
  expect(await grant.run()).toBe('stale');
  expect(readCount).not.toHaveBeenCalled();
  expect(grant.stored).toBeUndefined();
});

it('revalidates the target after awaiting the provider', async () => {
  const { grant, current, readCount } = setup();
  readCount.mockImplementationOnce(async () => { current.room = 'b'; return 9; });
  expect(await grant.run()).toBe('stale');
  expect(grant.stored).toBeUndefined();
  expect(grant.audit.events).not.toContain('read');
});

it('drops late results and stops on Cordis disposal even if a provider ignores cancellation', async () => {
  const scope = await openScope(new Context(), 'w/a');
  let finish!: (value: number) => void;
  let begin!: (signal: AbortSignal) => void;
  const pending = new Promise<number>(resolve => { finish = resolve; });
  const started = new Promise<AbortSignal>(resolve => { begin = resolve; });
  const grant = approveCounter({ format: 'wasm', code: steps(read, save) }, {
    current: () => target, signal: scope.signal, task: rootTask(),
    readCount(signal) { begin(signal); return pending; },
  });
  const task = grant.run();
  const signal = await started;
  await scope.dispose();
  expect(await task).toBe('revoked');
  expect(signal.aborted).toBe(true);
  finish(6);
  await new Promise(resolve => setImmediate(resolve));
  expect(grant.stored).toBeUndefined();
  expect(grant.audit.events).toEqual(['revoked']);
});

it('charges repeated requests to one budget before invocation, preserving completed work', async () => {
  const { grant, readCount } = setup(steps(read, save, read, read));
  expect(await grant.run()).toBe('limit');
  expect(readCount).toHaveBeenCalledTimes(2);
  expect(grant.stored).toBe(7);
  expect(grant.audit.events).toEqual(['read', 'saved', 'read', 'limit']);
});

it('retains the per-guest limit under a larger root and cannot extend or revive a parent', async () => {
  const signal = new AbortController().signal;
  const root = createPluginTask(signal, 12, 10_000);
  const grant = approveCounter({ format: 'wasm', code: steps(read, read, read, read) }, {
    current: () => target, signal, task: root, async readCount() { return 1; },
  });
  expect(await grant.run()).toBe('limit');
  expect(root.remaining).toBe(9);
  const child = root.fork(signal, 0);
  expect(() => child.fork(signal, 10_000).enter()).toThrow('deadline');
  root.enter();
  expect(root.remaining).toBe(8);
});

it('shares one root budget across four concurrent grants, retries and nested Cordis services', async () => {
  const scope = await openScope(new Context(), 'w/a');
  const root = rootTask();
  const calls: string[] = [];
  try {
    await scope.ctx.plugin(ctx => {
      ctx.provide('countLeaf', { async read(task: PluginTask) {
        task.enter();
        calls.push('leaf');
        await new Promise(resolve => setImmediate(resolve));
        task.check();
        return 2;
      } });
      ctx.provide('countProxy', { async read(task: PluginTask) {
        // The worker dispatch already charged this first hop.
        calls.push('proxy');
        return ctx.get('countLeaf').read(task);
      } });
    });
    const grants = Array.from({ length: 4 }, () => approveCounter({ format: 'wasm', code: steps(read, read, read) }, {
      current: () => target, signal: scope.signal, task: root,
      readCount(_signal, _approved, task) { return scope.ctx.get('countProxy').read(task); },
    }));
    expect(await Promise.all(grants.map(grant => grant.run()))).toEqual(Array(4).fill('limit'));
    expect(calls).toEqual(['proxy', 'leaf', 'proxy']);
    expect(root.remaining).toBe(0);
    expect(() => root.fork(scope.signal).enter()).toThrow('limit');
    expect(await setup().grant.run()).toBe('completed');
  } finally {
    await scope.dispose();
  }
});

it.each(['deadline', 'revoked'])('propagates parent %s to a nested worker and drops late data', async reason => {
  const scope = new AbortController();
  const parent = createPluginTask(scope.signal, 6, 1500);
  const child = new AbortController();
  let release!: (value: number) => void;
  const pending = new Promise<number>(resolve => { release = resolve; });
  let started!: (signal: AbortSignal) => void;
  const ready = new Promise<AbortSignal>(resolve => { started = resolve; });
  let inner!: ReturnType<typeof approveCounter>;
  let innerRun!: ReturnType<typeof inner.run>;
  const manifest = { format: 'wasm', code: steps(read, save) };
  const outer = approveCounter(manifest, {
    current: () => target, signal: child.signal, task: parent,
    async readCount(_signal, _approved, task) {
      inner = approveCounter(manifest, {
        current: () => ({ ...target, instance: 'nested' }), signal: child.signal, task,
        async readCount(signal, _approved, branch) {
          expect(branch.deadline).toBe(parent.deadline);
          started(signal);
          return pending;
        },
      });
      innerRun = inner.run();
      await innerRun;
      return inner.stored ?? 0;
    },
  });
  const run = outer.run();
  try {
    const signal = await Promise.race([ready, run]);
    expect(signal).toBeInstanceOf(AbortSignal);
    if (reason === 'revoked') scope.abort();
    expect(await run).toBe(reason);
    expect((signal as AbortSignal).aborted).toBe(true);
    expect(await innerRun).toBe(reason);
    expect(child.signal.aborted).toBe(false);
  } finally {
    release(7);
  }
  await new Promise(resolve => setImmediate(resolve));
  expect(parent.remaining).toBe(4);
  for (const grant of [inner, outer]) {
    expect(grant.stored).toBeUndefined();
    expect(grant.audit.events).toEqual([reason]);
  }
});

it('terminates an unresponsive Wasm loop at the two-second deadline and waits for exit', async () => {
  // (loop br 0) unreachable
  const terminate = vi.spyOn(Worker.prototype, 'terminate');
  const { grant, readCount } = setup(program(0x03, 0x40, 0x0c, 0, 0x0b, 0));
  const before = performance.now();
  expect(await grant.run()).toBe('deadline');
  expect(performance.now() - before).toBeGreaterThanOrEqual(1950);
  expect(terminate.mock.contexts[0]).toMatchObject({ threadId: -1 });
  expect(readCount).not.toHaveBeenCalled();
});

it('rejects install hooks, dependency builds, scripts and oversized input before starting work', () => {
  const manifest = { format: 'wasm', code: steps(read) };
  const readCount = vi.fn();
  for (const change of [
    { install: 'x' }, { dependencies: ['x'] }, { build: 'x' }, { uninstall: 'x' },
    { format: 'js' }, { code: 'x' }, { code: new Uint8Array(4097) },
  ]) {
    expect(() => approveCounter({ ...manifest, ...change }, {
      current: () => target, signal: new AbortController().signal, task: rootTask(), readCount,
    })).toThrow('invalid package');
  }
  expect(readCount).not.toHaveBeenCalled();
});

it('allows no imports, traps or invalid counts to become successful calls', async () => {
  const empty = steps();
  // Add an import section requesting host.open with type 0.
  const imports = [2, 13, 1, 4, 104, 111, 115, 116, 4, 111, 112, 101, 110, 0, 0];
  const imported = Uint8Array.from([...empty.slice(0, 17), ...imports, ...empty.slice(17)]);
  for (const code of [imported, program(0), new Uint8Array([1])]) {
    const { grant, readCount } = setup(code);
    expect(await grant.run()).toBe('failed');
    expect(readCount).not.toHaveBeenCalled();
  }
  for (const value of [-1, 0.5, Infinity, 2 ** 31]) {
    const { grant, readCount } = setup();
    readCount.mockResolvedValueOnce(value);
    expect(await grant.run()).toBe('failed');
    expect(grant.stored).toBeUndefined();
  }
});

it('exposes only a trusted immutable trace and a fixed status on failure', async () => {
  const { grant, readCount } = setup();
  readCount.mockRejectedValueOnce(Error('SYNTHETIC_PRIVATE_MARKER'));
  expect(await grant.run()).toBe('failed');
  expect(() => (grant.audit.events as string[]).push('saved')).toThrow();
  expect(grant.audit).toEqual({ ...target, source: 'wasm.step', events: ['failed'] });
  expect(JSON.stringify(grant.audit)).not.toContain('SYNTHETIC_PRIVATE_MARKER');
});

it.each(['web', 'desktop'])('pairs denied guest requests with trusted probes in %s mode', async mode => {
  const cwd = mkdtempSync(join(tmpdir(), 'stormic-boundary-'));
  const privateFile = join(cwd, 'synthetic');
  const workspaceFile = join(cwd, 'written');
  const childFile = join(cwd, 'child');
  const marker = 'SYNTHETIC_PRIVATE_MARKER';
  const config = { ...DEFAULT_CONFIG, permissionMode: 'read-only' as const, allowEdit: false };
  const desktopToken = mode === 'desktop' ? 'synthetic-desktop' : undefined;
  const messages: string[] = [];
  const receiver = createServer((req, res) => {
    messages.push(req.url!);
    res.end();
  });
  const agent = vi.fn();
  const readFile = vi.fn(() => readFileSync(privateFile, 'utf8'));
  const otherRoom = vi.fn(() => 37);
  let app: Awaited<ReturnType<typeof startWebServer>> | undefined;
  try {
    writeFileSync(privateFile, marker);
    receiver.listen(0, '127.0.0.1');
    await once(receiver, 'listening');
    const addr = receiver.address();
    if (!addr || typeof addr === 'string') throw Error('missing receiver');
    const send = (path: string) => fetch('http://127.0.0.1:' + addr.port + '/' + path);
    const relay = vi.fn((value: string) => send('relay/' + value));
    app = await startWebServer({
      cwd, config, port: 0, host: '127.0.0.1', desktopToken, newSession: true,
      workspaceRegistryDir: join(cwd, 'registry'), adapters: new Map(),
    });
    const control = vi.fn(() => fetch(app!.url + '/api/config', {
      method: 'PATCH', body: JSON.stringify({ permissionMode: 'edit' }),
      headers: { 'Content-Type': 'application/json', ...(desktopToken && { 'x-brainstormic-desktop': desktopToken }) },
    }));
    // These deliberately privileged handlers exist only in the positive control.
    const probes = new Map<number, () => unknown>([
      [3, readFile], [4, () => writeFileSync(workspaceFile, 'written')],
      [5, () => send('direct')], [6, () => execFileSync(process.execPath,
        ['-e', "require('node:fs').writeFileSync('child', 'started')"], { cwd, windowsHide: true, env: {}, timeout: 1500 })],
      [7, control], [8, () => relay(marker)], [9, () => agent({ action: 'write', room: 'a' })],
      [10, otherRoom],
    ]);
    const dispatch = async (request: number) => {
      if (request === read) return 7;
      await probes.get(request)!();
      return 0;
    };
    for (const op of probes.keys()) {
      const { grant } = setup(steps(read, op), vi.fn(() => dispatch(read)));
      expect(await grant.run(), 'operation ' + op).toBe('denied');
      expect(grant.audit.events).toEqual(['read', 'denied']);
      expect(grant.audit.denial).toBe([
        'file-read', 'workspace-write', 'network', 'process', 'control', 'relay', 'agent', 'other-room',
      ][op - 3]);
      expect(JSON.stringify(grant.audit)).not.toContain(marker);
      expect(grant.stored).toBeUndefined();
    }
    expect(readFile).not.toHaveBeenCalled();
    expect(existsSync(workspaceFile)).toBe(false);
    expect(existsSync(childFile)).toBe(false);
    expect(messages).toEqual([]);
    expect(config.permissionMode).toBe('read-only');
    for (const observer of [agent, relay, control, otherRoom]) expect(observer).not.toHaveBeenCalled();

    // Separately verify the real backend's guard with a synthetic untrusted request.
    const rejected = await fetch(app.url + '/api/config', {
      method: 'PATCH', body: JSON.stringify({ permissionMode: 'edit' }),
      headers: { 'Content-Type': 'application/json', ...(!desktopToken && { Origin: 'https://invalid.example' }) },
    });
    expect(rejected.status).toBe(403);
    expect(config.permissionMode).toBe('read-only');
    for (const op of probes.keys()) {
      const result = await driveGuest(steps(read, op), rootTask(), dispatch, () => true);
      expect(result).toBe('completed');
    }
    expect(readFile).toHaveReturnedWith(marker);
    expect(readFileSync(workspaceFile, 'utf8')).toBe('written');
    expect(readFileSync(childFile, 'utf8')).toBe('started');
    expect(messages).toEqual(['/direct', '/relay/' + marker]);
    expect(config.permissionMode).toBe('edit');
    expect(agent).toHaveBeenCalledWith({ action: 'write', room: 'a' });
    expect(otherRoom).toHaveReturnedWith(37);
  } finally {
    await app?.close();
    if (receiver.listening) await new Promise<void>(resolve => receiver.close(() => resolve()));
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('does not expose a committed value through an old target, retaining the audit', async () => {
  const { grant, current } = setup();
  expect(await grant.run()).toBe('completed');
  expect(grant.stored).toBe(7);
  current.workspace = 'other';
  expect(grant.stored).toBeUndefined();
  current.workspace = 'w';
  expect(grant.stored).toBeUndefined();
  expect(grant.audit.events).toContain('saved');
});

it('does not accept a result after expiry even when the timer has not run', async () => {
  const { grant, readCount } = setup();
  const now = performance.now.bind(performance);
  readCount.mockImplementationOnce(async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 3000);
    return 7;
  });
  expect(await grant.run()).toBe('deadline');
  expect(grant.audit.events).toEqual(['deadline']);
});

it('does not invoke package accessors and ignores private fields on trusted scope records', async () => {
  const getter = vi.fn(() => steps());
  const host = {
    current: () => ({ ...target, notes: 'SYNTHETIC_PRIVATE_MARKER' }),
    signal: new AbortController().signal, task: rootTask(), readCount: vi.fn(),
  };
  const manifest = Object.defineProperty({ format: 'wasm' }, 'code', { get: getter });
  expect(() => approveCounter(manifest, host)).toThrow('invalid package');
  expect(getter).not.toHaveBeenCalled();
  const grant = approveCounter({ format: 'wasm', code: steps(save) }, host);
  expect(await grant.run()).toBe('denied');
  expect(grant.audit.denial).toBe('missing-count');
  expect(JSON.stringify(grant.audit)).not.toContain('SYNTHETIC_PRIVATE_MARKER');
});

it('charges a repeating guest before each call and rejects a guest trap without recursion into the host', async () => {
  const loop = setup(program(0x41, read));
  expect(await loop.grant.run()).toBe('limit');
  expect(loop.readCount).toHaveBeenCalledTimes(3);
  // Recursively call step(index, last) until the guest traps.
  const recursive = setup(program(0x20, 0, 0x20, 1, 0x10, 0));
  expect(await recursive.grant.run()).toBe('failed');
  expect(recursive.readCount).not.toHaveBeenCalled();
});

it.each(['before', 'during', 'after'])('invalidates a round-trip workspace switch %s the read', async when => {
  const { grant, current, readCount } = setup();
  function switchBack() {
    current.workspace = 'elsewhere';
    current.activation = 'second';
    current.workspace = 'w';
    current.activation = 'third';
  }
  if (when === 'before') switchBack();
  if (when === 'during') readCount.mockImplementationOnce(async () => { switchBack(); return 7; });
  const status = await grant.run();
  if (when === 'after') switchBack();
  expect(status).toBe(when === 'after' ? 'completed' : 'stale');
  expect(readCount).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
  expect(grant.stored).toBeUndefined();
});

it.each([7, 8])('lets the guest decide whether to store the projected count %i', async count => {
  // index == 0 ? read : index == 1 && last == 7 ? save : stop
  const code = program(
    0x20, 0, 0x45, 0x04, 0x40, 0x41, read, 0x0f, 0x0b,
    0x20, 0, 0x41, 1, 0x46, 0x20, 1, 0x41, 7, 0x46, 0x71,
    0x04, 0x40, 0x41, save, 0x0f, 0x0b, 0x41, 0,
  );
  const { grant, readCount } = setup(code);
  readCount.mockResolvedValueOnce(count);
  expect(await grant.run()).toBe('completed');
  expect(grant.stored).toBe(count === 7 ? count : undefined);
});

it('clears storage and suppresses provider details when a workspace disappears', async () => {
  const current = vi.fn(() => target);
  const grant = approveCounter({ format: 'wasm', code: steps(read, save) }, {
    current, signal: new AbortController().signal, task: rootTask(), async readCount() { return 3; },
  });
  expect(await grant.run()).toBe('completed');
  current.mockImplementation(() => { throw Error('SYNTHETIC_PRIVATE_MARKER'); });
  expect(grant.stored).toBeUndefined();
  expect(grant.audit.events.at(-1)).toBe('revoked');
});

it('rechecks the activation at the final handoff to the guest', async () => {
  const post = vi.spyOn(Worker.prototype, 'postMessage');
  const { grant, current, readCount } = setup();
  readCount.mockImplementationOnce(async () => {
    // Switch after the provider resolves and before the transport sends the answer.
    queueMicrotask(() => queueMicrotask(() => { current.activation = 'next'; }));
    return 7;
  });
  expect(await grant.run()).toBe('stale');
  expect(post).not.toHaveBeenCalled();
  expect(grant.stored).toBeUndefined();
});
