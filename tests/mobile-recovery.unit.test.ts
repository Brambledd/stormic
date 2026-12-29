import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

const script = readFileSync('android/assets/mobile.js', 'utf8').replace(/^import .*$/m, '');
afterEach(() => { vi.useRealTimers(); });

function mobile() {
  vi.useFakeTimers();
  let init: (ev: unknown) => void;
  const sent: { id: string; action: string; payload: { after?: number; limit?: number } }[] = [];
  const applied: number[] = [];
  const banner = { textContent: '', classList: { remove() {}, toggle() {} }, addEventListener() {} };
  const ctx = {
    setTimeout, clearTimeout,
    window: { addEventListener(type: string, fn: typeof init) { if (type === 'message') init = fn; } },
    document: { getElementById(id: string) { return id === 'banner' ? banner : { addEventListener() {} }; } },
    record: (n: number) => applied.push(n),
  };
  const hooks = runInNewContext(script + `
    applyRoomResponse = d => { app.activeTurns = d.active; app.latestSeq = d.seq; record(d.seq); };
    ({ app, rpc, pendingRpcs, loadOlderMessages });
  `, ctx);
  const attach = () => {
    const port = { close() {}, postMessage(raw: string) { sent.push(JSON.parse(raw)); },
      onmessage: (_ev: { data: string }) => {} };
    init({ data: 'init', ports: [port] });
    return (msg: object) => port.onmessage({ data: JSON.stringify(msg) });
  };
  const deliver = attach();
  return { ...hooks, sent, applied, banner, attach, deliver,
    life: (detail: string) => deliver({ event: 'lifecycle', detail }),
    reply: (i: number, active = false) => deliver({ id: sent[i]!.id, ok: true, data: { seq: i + 1, active: active ? [1] : [] } }),
  };
}

it('recovers from a missing callback after active-to-idle transition, discarding a late reply', async () => {
  const m = mobile();
  m.reply(0, true);
  await vi.advanceTimersByTimeAsync(1000);
  m.reply(1);
  await vi.advanceTimersByTimeAsync(2400);
  expect(m.sent).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(30700);
  expect(m.sent).toHaveLength(4);
  m.reply(3);
  m.reply(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.applied).toEqual([1, 2, 4]);
  expect(m.pendingRpcs.size).toBe(0);
  expect(m.app.polling).toBe(false);
});

it('resumes after two minutes in the background and never accumulates idle polls', async () => {
  const m = mobile();
  m.life('paused');
  await vi.advanceTimersByTimeAsync(122000);
  expect(m.sent).toHaveLength(1);
  m.life('resumed');
  m.life('resumed');
  expect(m.sent).toHaveLength(2);
  m.reply(0);
  m.reply(1);
  await vi.advanceTimersByTimeAsync(2400);
  expect(m.sent).toHaveLength(3);
  expect(m.applied).toEqual([2]);
});

it('invalidates outstanding reads on network changes, without resending writes', async () => {
  const m = mobile();
  const write = m.rpc('sendMessage', { id: 'same-id' }).catch((err: Error) => err);
  m.life('network');
  await vi.advanceTimersByTimeAsync(45000);
  expect((await write).code).toBe('timeout');
  expect(m.sent.filter((r: { action: string }) => r.action === 'sendMessage')).toHaveLength(1);
  expect(m.pendingRpcs.size).toBeLessThanOrEqual(1);
});

it('can replace a broken port and report a closed listener separately from transport loss', async () => {
  const m = mobile();
  const deliver = m.attach();
  await vi.advanceTimersByTimeAsync(2400);
  const last = m.sent.at(-1);
  expect(last.id).not.toBe(m.sent[0].id);
  deliver({ id: last.id, ok: false, code: 'refused', error: '电脑拒绝连接' });
  await vi.advanceTimersByTimeAsync(0);
  expect(m.banner.textContent).toBe('电脑拒绝连接');
  expect(m.app.polling).toBe(false);
});

it('keeps a single poll running for six idle minutes and recovers after a transient failure', async () => {
  const m = mobile();
  m.reply(0, true);
  await vi.advanceTimersByTimeAsync(1000);
  for (let i = 1; i <= 150; i++) {
    expect(m.sent).toHaveLength(i + 1);
    expect(m.pendingRpcs.size).toBe(1);
    m.reply(i);
    await vi.advanceTimersByTimeAsync(2400);
  }
  m.deliver({ id: m.sent[151].id, ok: false, code: 'network' });
  await vi.advanceTimersByTimeAsync(700);
  m.reply(152);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.app.failures).toBe(0);
  expect(m.applied.at(-1)).toBe(153);
  expect(m.pendingRpcs.size).toBe(0);
});

it('ignores an old room response after a switch, then polls the new room', async () => {
  const m = mobile();
  m.app.epoch++;
  m.reply(0);
  await vi.advanceTimersByTimeAsync(2400);
  expect(m.applied).toEqual([]);
  m.reply(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.applied).toEqual([2]);
});

it('shrinks a failing first page, then preserves the cursor and size of forward deltas', async () => {
  const m = mobile();
  const fail = (index: number) => m.deliver({ id: m.sent[index].id, ok: false, code: 'network' });
  expect(m.sent[0].payload).toMatchObject({ after: 0, limit: 40 });
  fail(0);
  await vi.advanceTimersByTimeAsync(700);
  expect(m.sent[1].payload).toMatchObject({ after: 0, limit: 2 });
  fail(1);
  await vi.advanceTimersByTimeAsync(1500);
  expect(m.sent[2].payload).toMatchObject({ after: 0, limit: 1 });
  m.reply(2);
  await vi.advanceTimersByTimeAsync(2400);
  expect(m.sent[3].payload).toMatchObject({ after: 3, limit: 40 });
  fail(3);
  await vi.advanceTimersByTimeAsync(700);
  expect(m.sent[4].payload).toMatchObject({ after: 3, limit: 40 });
});

it('resumes from the last seen message on a new bridge without skipping intervening messages', async () => {
  const m = mobile();
  m.reply(0);
  await vi.advanceTimersByTimeAsync(0);
  m.attach();
  expect(m.sent[1].payload.after).toBe(1);
});

it('keeps the history anchor on timeout and reduces the next manual page without resending', async () => {
  const m = mobile();
  m.reply(0);
  await vi.advanceTimersByTimeAsync(0);
  m.app.hasMore = true;
  m.app.oldestSeq = 42;
  for (const [offset, limit] of [40, 3, 1].entries()) {
    const result = m.loadOlderMessages();
    const req = m.sent[offset + 1];
    expect(req.payload).toMatchObject({ before: 42, limit });
    m.deliver({ id: req.id, ok: false, code: 'network' });
    await result;
    expect(m.sent).toHaveLength(offset + 2);
    expect(m.app.loadingOlder).toBe(false);
  }
});
