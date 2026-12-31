import { beforeEach, expect, it, vi } from 'vitest';
import { comparisonMode, setComparisonMode, watchComparisonView } from '../src/web/public/modules/comparison-view.js';

const { state, apiFetch } = vi.hoisted(() => ({
  state: { comparisonPlugins: true, workspaceId: 'w', sessionId: '' }, apiFetch: vi.fn(),
}));
vi.mock('../src/web/public/modules/state.js', () => ({
  state, apiFetch, scopeKey: () => state.workspaceId + '::' + state.sessionId,
}));

const comparison = { consensus: ['private'], divergences: [{ topic: 'private' }, { topic: 'private' }] };
const view = { order: ['divergences', 'consensus'], badge: 2, sources: ['B@1', 'A@1'] };
const response = { ok: true, comparison, presentation: view };

beforeEach(({ task }) => {
  state.comparisonPlugins = true;
  state.sessionId = task.id;
  state.workspaceId = 'w';
  apiFetch.mockReset();
});

it('sets a room default without dispatch and rejects disabled or unknown modes', () => {
  expect(setComparisonMode('ab')).toBe(true);
  expect(comparisonMode()).toBe('ab');
  expect(setComparisonMode('external')).toBe(false);
  expect(setComparisonMode('constructor')).toBe(false);
  state.comparisonPlugins = false;
  expect(setComparisonMode('a')).toBe(false);
  expect(comparisonMode()).toBeUndefined();
  state.comparisonPlugins = true;
  expect(comparisonMode()).toBe('ab');
  expect(setComparisonMode('off')).toBe(true);
  expect(comparisonMode()).toBe('off');
  expect(apiFetch).not.toHaveBeenCalled();
});

it('omits the mode when disabled and remembers each selection within its workspace and room', async () => {
  state.comparisonPlugins = false;
  expect(comparisonMode()).toBeUndefined();
  state.comparisonPlugins = true;
  expect(comparisonMode()).toBe('off');
  const render = vi.fn();
  const change = watchComparisonView('off', response, () => true, render);
  expect(render).toHaveBeenLastCalledWith({});
  apiFetch.mockResolvedValue({ ok: true, presentation: view });
  await change('ab');
  expect(render).toHaveBeenLastCalledWith(view);
  expect(apiFetch).toHaveBeenCalledWith('/api/compare-replies/view', {
    method: 'POST',
    body: JSON.stringify({ sessionId: state.sessionId, comparisonMode: 'ab', consensus: 1, divergences: 2 }),
  });
  expect(comparisonMode()).toBe('ab');
  state.workspaceId = 'other';
  expect(comparisonMode()).toBe('off');
  state.workspaceId = 'w';
  const room = state.sessionId;
  state.sessionId = 'other';
  expect(comparisonMode()).toBe('off');
  state.sessionId = room;
  expect(comparisonMode()).toBe('ab');
  await change('off');
  expect(render).toHaveBeenLastCalledWith({});
  expect(apiFetch).toHaveBeenCalledTimes(1);
});

it('checks the initial presentation against the nonempty sections, real count and source labels', () => {
  const render = vi.fn();
  watchComparisonView('ab', response, () => true, render);
  expect(render).toHaveBeenLastCalledWith(view);
  for (const presentation of [
    undefined, null, {}, { ...view, order: ['consensus'] }, { ...view, order: ['consensus', 'consensus'] },
    { ...view, order: [...view.order, 'extra'] }, { ...view, order: 'divergences,consensus' },
    { ...view, badge: 3 }, { ...view, badge: '2' }, { ...view, html: 'private' },
    { ...view, sources: ['<img>'] }, { ...view, sources: [] }, { ...view, sources: [1] },
    { ...view, sources: ['A@1', 'A@1'] },
  ]) {
    watchComparisonView('ab', { ...response, presentation }, () => true, render);
    expect(render).toHaveBeenLastCalledWith(null);
  }
  expect(apiFetch).not.toHaveBeenCalled();
});

it('allows a comparison with no differences, without a count or an invented section', () => {
  const render = vi.fn();
  const comparison = { consensus: ['shared'], divergences: [] };
  const presentation = { order: ['consensus'], sources: ['B@1'] };
  watchComparisonView('b', { ok: true, comparison, presentation }, () => true, render);
  expect(render).toHaveBeenLastCalledWith(presentation);
  watchComparisonView('ab', { ...response, comparison }, () => true, render);
  expect(render).toHaveBeenLastCalledWith(null);
});

it('falls back if a delayed or mixed-version server returns a different mode under valid source labels', () => {
  const render = vi.fn();
  for (const [mode, presentation] of [
    ['ab', { ...view, sources: ['A@1', 'B@1'] }],
    ['ab', { ...view, order: ['consensus', 'divergences'] }],
    ['ab', { order: view.order, sources: view.sources }],
    ['a', { ...view, sources: ['A@1'] }],
    ['b', { ...view, sources: ['B@1'] }],
  ] as const) {
    watchComparisonView(mode, { ...response, presentation }, () => true, render);
    expect(render).toHaveBeenLastCalledWith(null);
  }
});

it('keeps the original in shadow mode and recovers locally on bad responses and network errors', async () => {
  const render = vi.fn();
  const change = watchComparisonView('shadow', { ok: true, comparison }, () => true, render);
  expect(render).toHaveBeenLastCalledWith({});
  apiFetch.mockResolvedValueOnce({ ok: true });
  await change('shadow');
  expect(render).toHaveBeenLastCalledWith({});
  for (const data of [
    null, { ok: false, presentation: view }, { ...response, presentationFailed: true },
    { ok: true, presentation: { ...view, badge: -1 } },
  ]) {
    apiFetch.mockResolvedValueOnce(data);
    await change('ab');
    expect(render).toHaveBeenLastCalledWith(null);
  }
  apiFetch.mockRejectedValueOnce(new Error('offline'));
  await change('a');
  expect(render).toHaveBeenLastCalledWith(null);
  expect(apiFetch).toHaveBeenCalledTimes(6);
});

it('discards stale answers after another choice, restoring the original or leaving the room', async () => {
  const render = vi.fn();
  let current = true;
  const change = watchComparisonView('off', response, () => current, render);
  let finish!: (value: unknown) => void;
  apiFetch.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const first = change('ab');
  const late = finish;
  const second = change('a');
  const a = { order: view.order, sources: ['A@1'] };
  finish({ ok: true, presentation: a });
  await second;
  late(response);
  await first;
  expect(render).toHaveBeenLastCalledWith(a);
  const third = change('ab');
  await change('off');
  finish(response);
  await third;
  expect(render).toHaveBeenLastCalledWith({});
  const fourth = change('ab');
  current = false;
  finish(response);
  await fourth;
  expect(render).toHaveBeenCalledTimes(3);
  await change('b');
  expect(apiFetch).toHaveBeenCalledTimes(4);
});
