import { existsSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { comparisonFixture, sample } from '../scripts/cordis-fixture.js';
import type { ReplyComparison } from '../src/core/types.js';
import * as plugins from '../experiments/cordis/display.js';

const request = { sessionId: 'a', replyToSeq: 1, messageSeqs: [3, 2] };
const counts = { sessionId: 'a', consensus: 1, divergences: 2 };
const flag = 'STORMIC_CORDIS_COMPARISON';
let app: Awaited<ReturnType<typeof comparisonFixture>>;
beforeEach(async () => {
  vi.stubEnv(flag, '1');
  app = await comparisonFixture();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await app?.close();
});

async function compare(extra: object = {}) {
  const response = await app.post('compare-replies', { ...request, ...extra });
  const data = await response.json() as {
    comparison: ReplyComparison;
    presentation?: Awaited<ReturnType<typeof plugins.renderComparison>>;
    presentationFailed?: boolean;
  };
  expect(response.status, JSON.stringify(data)).toBe(200);
  return data;
}

it('keeps cached analysis, history, and read-only calls unchanged as room modes change', async () => {
  const journal = app.store.loadSession('a')!.messages;
  const off = await compare();
  expect(Object.keys(off).sort()).toEqual(['comparison', 'ok']);
  expect(off.comparison).toMatchObject({ key: '1:2,3', consensus: sample.consensus });
  expect(await compare({ comparisonMode: 'shadow' })).toEqual(off);
  const active = await compare({ comparisonMode: 'ab' });
  expect(active.comparison).toEqual(off.comparison);
  expect(active.presentation).toEqual({ order: ['divergences', 'consensus'], badge: 2, sources: ['B@1','A@1'] });
  expect(await compare({ comparisonMode: 'off' })).toEqual(off);
  expect(app.calls).toHaveLength(1);
  const { cwd, permissionMode, sessionId } = app.calls[0]!;
  expect(permissionMode).toBe('read-only');
  expect(sessionId).toBeUndefined();
  expect(cwd).not.toBe(app.cwd);
  expect(existsSync(cwd)).toBe(false);
  const fresh = await compare({ forceRefresh: true, comparisonMode: 'a' });
  expect(fresh.presentation).toEqual({ order: ['divergences','consensus'], sources: ['A@1'] });
  expect(fresh.comparison.key).toBe(off.comparison.key);
  expect(app.calls).toHaveLength(2);
  expect(app.store.loadSession('a')!.messages).toEqual(journal);
});

it('keeps empty differences and unstructured fallback intact', async () => {
  app.responses.push(JSON.stringify({ consensus: ['同意'], divergences: [] }), 'plain text');
  const empty = await compare({ comparisonMode: 'ab' });
  expect(empty.comparison.divergences).toEqual([]);
  expect(empty.presentation?.order).toEqual(['consensus']);
  expect(empty.presentation?.badge).toBeUndefined();
  const raw = await compare({ comparisonMode: 'ab', forceRefresh: true });
  expect(raw.comparison.fallbackMarkdown).toBe('plain text');
  expect(raw.presentation).toBeUndefined();
  expect(await compare()).toEqual(raw);
  expect(app.calls).toHaveLength(2);
});

it('reports interruption before a nonzero CLI exit and never caches a partial comparison', async () => {
  const invoke = vi.spyOn(app.adapter, 'invoke').mockImplementationOnce(async function* (req) {
    yield { type: 'text_delta', text: 'unfinished' };
    await app.post('stop', {});
    expect(req.signal.aborted).toBe(true);
    yield { type: 'done', exitCode: 1 };
  });
  const failed = await app.post('compare-replies', { ...request, comparisonMode: 'ab' });
  expect(failed.status).toBe(409);
  expect(await failed.json()).toMatchObject({ error: '对比已停止或超时。' });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect((await compare({ comparisonMode: 'ab' })).presentation?.badge).toBe(2);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('scopes changes to a room, rejects stale requests and drops choices on restart', async () => {
  expect((await compare({ comparisonMode: 'ab' })).presentation?.badge).toBe(2);
  expect((await app.post('sessions/b/load', {})).ok).toBe(true);
  expect((await app.post('compare-replies/view', { ...counts, comparisonMode:'b' })).status).toBe(409);
  const b = await compare({ sessionId: 'b' });
  expect(b.presentation).toBeUndefined();
  expect(b.comparison.key).toBe('1:2,3');
  await app.restart();
  expect((await compare()).presentation).toBeUndefined();
  expect(app.calls).toHaveLength(3);
});

it('switches views using bounded counts without ever starting a model', async () => {
  const view = (patch: object) => app.post('compare-replies/view', { ...counts, comparisonMode: 'b', ...patch });
  const response = await view({});
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, presentation: { order: ['consensus','divergences'], badge: 2, sources: ['B@1'] } });
  for (const patch of [{ consensus: -1 }, { divergences: 7 }, { consensus: 'raw' }, { comparisonMode: 'external' }]) {
    expect((await view(patch)).status).toBe(400);
  }
  expect(app.calls).toHaveLength(0);
});

it('does not enter plugins when off, observes without changing output, and recovers without a retry', async () => {
  const render = vi.spyOn(plugins, 'renderComparison');
  const off = await compare();
  expect(render).not.toHaveBeenCalled();
  expect(await compare({ comparisonMode:'shadow' })).toEqual(off);
  expect(render).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/a$/), { consensus: 1, divergences: 2 }, 'shadow',
    expect.objectContaining({ signal: expect.any(AbortSignal), remaining: 0 }));
  render.mockRejectedValueOnce(new Error('private failure'));
  expect(await compare({ comparisonMode:'ab' })).toEqual({ ...off, presentationFailed:true });
  expect(await compare()).toEqual(off);
  expect(app.calls).toHaveLength(1);
});

it('checks the active room again after the plugin resolves', async () => {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const render = vi.spyOn(plugins, 'renderComparison').mockImplementationOnce(async () => {
    await gate;
    return { order: ['divergences','consensus'], sources: ['A@1'] };
  });
  const pending = app.post('compare-replies', { ...request, comparisonMode: 'a' });
  try {
    await expect.poll(() => render.mock.calls.length).toBe(1);
    expect((await app.post('sessions/b/load', {})).ok).toBe(true);
  } finally {
    resume();
  }
  expect((await pending).status).toBe(409);
  expect(app.calls).toHaveLength(1);
});

it.each(['compare-replies', 'compare-replies/view'])('rejects a no-view A-B-A result on %s', async path => {
  // A second window keeps the very same Room alive through both switches.
  const observer = await fetch(app.url + '/api/events?session=a', { headers: { 'X-Brainstorm-View': 'observer' } });
  expect(observer.status).toBe(200);
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const render = vi.spyOn(plugins, 'renderComparison').mockImplementationOnce(async () => {
    await gate; // The provider can ignore cancellation.
    return { order: ['consensus'], sources: [] };
  });
  const body = { ...(path.endsWith('/view') ? counts : request), comparisonMode: 'a' };
  const pending = app.post(path, body);
  try {
    await expect.poll(() => render.mock.calls.length).toBe(1);
    for (const id of ['b', 'a']) expect((await app.post(`sessions/${id}/load`, {})).ok).toBe(true);
  } finally {
    resume();
    await observer.body?.cancel();
  }
  expect((await pending).status).toBe(409);
  expect(render.mock.calls[0]![3].signal.aborted).toBe(true);
  expect((await app.post(path, body)).status).toBe(200);
  expect(app.calls).toHaveLength(path.endsWith('/view') ? 0 : 1);
});

it('keeps an observer active across unnamed navigation and revokes it on reconnect', async () => {
  const headers = { 'X-Brainstorm-View': 'observer', 'Content-Type': 'application/json' };
  const connect = () => fetch(app.url + '/api/events?session=a', { headers });
  const stream = await connect();
  const render = vi.spyOn(plugins, 'renderComparison');
  const view = () => fetch(app.url + '/api/compare-replies/view', {
    headers, method: 'POST', body: JSON.stringify({ ...counts, comparisonMode: 'b' }),
  });
  let replacement: Response | undefined;
  try {
    expect((await view()).status).toBe(200);
    const first = render.mock.calls[0]![3];
    expect((await app.post('sessions/b/load', {})).ok).toBe(true);
    expect(first.signal.aborted).toBe(false);
    replacement = await connect();
    expect(first.signal.aborted).toBe(true);
    expect((await view()).status).toBe(200);
  } finally {
    await stream.body?.cancel();
    await replacement?.body?.cancel();
  }
});

it('keeps the unmodified API when the experiment is not enabled', async () => {
  vi.stubEnv(flag, undefined);
  await app.restart();
  expect(await compare({ comparisonMode: 'ab' })).toEqual(await compare());
  expect((await app.post('compare-replies/view', { ...counts, comparisonMode:'b' })).status).toBe(404);
  expect(app.calls).toHaveLength(1);
});

it('keeps the desktop backend on the original view even if it inherits the Web experiment flag', async () => {
  const token = 'cordis-desktop-test';
  await app.restart(token);
  const headers = { 'X-Brainstormic-Desktop': token, 'Content-Type': 'application/json' };
  const state = await fetch(app.url + '/api/state', { headers });
  expect(state.status).toBe(200);
  expect(await state.json()).not.toHaveProperty('capabilities.comparisonPlugins');
  const post = (path: string, body: object) => fetch(app.url + '/api/compare-replies' + path, {
    method: 'POST', headers, body: JSON.stringify({ ...body, comparisonMode: 'ab' }),
  });
  expect((await post('/view', counts)).status).toBe(404);
  const original = await post('', request);
  expect(original.status).toBe(200);
  expect(Object.keys(await original.json() as object).sort()).toEqual(['comparison', 'ok']);
  expect(app.calls).toHaveLength(1);
});

it('replays identical fixtures with and without the experiment across refresh, navigation and restart', async () => {
  async function replay(enabled: boolean) {
    vi.stubEnv(flag, enabled ? '1' : undefined);
    await app.restart();
    const before = app.calls.length;
    app.responses.push(JSON.stringify(sample), JSON.stringify({ consensus: ['一致'], divergences: [] }),
      'plain text', JSON.stringify(sample), JSON.stringify(sample));
    const results: Omit<ReplyComparison, 'createdAt'>[] = [];
    async function collect(sessionId = 'a', forceRefresh = false) {
      const { comparison } = await compare({ sessionId, forceRefresh, comparisonMode: 'ab' });
      const { createdAt, ...stable } = comparison;
      expect(typeof createdAt).toBe('number');
      results.push(stable);
    }
    await collect();
    await collect();
    await collect('a', true);
    await collect('a', true);
    expect((await app.post('sessions/b/load', {})).ok).toBe(true);
    await collect('b');
    await app.restart();
    await collect();
    const calls = app.calls.slice(before);
    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call.permissionMode).toBe('read-only');
      expect(call.sessionId).toBeUndefined();
      expect(call.cwd).not.toBe(app.cwd);
      expect(existsSync(call.cwd)).toBe(false);
    }
    for (const id of ['a','b']) expect(app.store.loadSession(id)!.messages).toHaveLength(3);
    return { results, prompts: calls.map(c => c.prompt) };
  }
  expect(await replay(true)).toEqual(await replay(false));
});
