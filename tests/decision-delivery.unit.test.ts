import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/core/config.js';
import { saveProjectMemory } from '../src/core/memory.js';
import { changeMemory, evidence, readMemories, recallMemories } from '../src/core/memory-store.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import type { AdapterInvokeRequest, AgentAdapter, Message } from '../src/core/types.js';

const dirs: string[] = [];
function temp() {
  const cwd = mkdtempSync(join(tmpdir(), 'bs-dec-deliv-'));
  dirs.push(cwd);
  return cwd;
}
afterEach(() => {
  for (const cwd of dirs.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

const root = 'primary';

function makeRoom(opts: {
  adapterKind?: 'codex' | 'openai-api';
  canReadMemorySource?: (sessionId: string) => boolean;
  onFirstError?: (cwd: string) => void;
  cwd?: string;
} = {}) {
  const cwd = opts.cwd ?? temp();
  const kind = opts.adapterKind ?? 'codex';
  const agent = {
    id: 'one',
    name: 'one',
    adapter: kind,
    aliases: ['@one'],
    role: 'review',
    enabled: true,
    ...(kind === 'openai-api' ? { model: 'gpt-test', apiBaseUrl: 'http://localhost:9999/v1' } : {}),
  };
  writeFileSync(join(cwd, 'brainstormic.config.json'), JSON.stringify({
    permissionMode: 'read-only',
    agents: [agent],
    nativeContextDedup: true,
  }));
  const { config } = loadConfig(cwd);
  const store = new SessionStore(cwd);
  const calls: AdapterInvokeRequest[] = [];
  let attemptCount = 0;
  const adapter: AgentAdapter = {
    kind,
    async checkAvailable() { return { ok: true }; },
    async *invoke(req) {
      calls.push(req);
      attemptCount += 1;
      if (opts.onFirstError && req.sessionId) {
        opts.onFirstError(cwd);
        yield { type: 'error', message: 'session not found' };
        return;
      }
      yield { type: 'session_init', sessionId: req.sessionId ?? 'thread-' + calls.length };
      yield { type: 'text_delta', text: 'ok' };
      yield { type: 'done', finalText: 'ok' };
    },
  };
  const room = new BrainstormRoom({
    cwd,
    config,
    adapters: new Map([[kind, adapter]]),
    store,
    canReadMemorySource: opts.canReadMemorySource,
  });
  return { cwd, store, room, calls };
}

it('resolves superseded alias to current active decision without leaking old alias into prompt', () => {
  const cwd = temp();
  const store = new SessionStore(cwd);
  const m1: Message = { id: 'm1', role: 'user', senderId: 'u', senderName: 'User', timestamp: 1, seq: 1, content: '订单导入走蓝线' };
  const m2: Message = { id: 'm2', role: 'user', senderId: 'u', senderName: 'User', timestamp: 2, seq: 2, content: '订单导入改走绿线' };
  store.appendMessage('s1', m1);
  store.appendMessage('s2', m2);

  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-init-blue',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入走蓝线',
    aliases: ['蓝线'],
  }, evidence('s1', m1));
  const blue = readMemories(cwd).list(root)[0]!;

  changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-prop-green',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入改走绿线',
  }, evidence('s2', m2));
  const greenCand = readMemories(cwd).list(root).find(e => e.status === 'candidate')!;

  changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-res-green',
    id: greenCand.id,
    revision: greenCand.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'supersede',
  });

  // Querying old alias "蓝线" resolves to green and excludes old "蓝线" text from prompt line
  const hits = recallMemories(cwd, root, '之前的蓝线怎么接？');
  expect(hits).toHaveLength(1);
  expect(hits[0]!.id).toBe(greenCand.id);
  expect(hits[0]!.line).toContain('订单导入改走绿线');
  expect(hits[0]!.line).not.toContain('蓝线');

  // Cross-root isolation: 'tree' gets nothing
  expect(recallMemories(cwd, 'tree', '之前的蓝线怎么接？')).toHaveLength(0);

  // Permission check: if s1 (old hop) is unauthorized, fail closed without falling back
  const stats = { unavailable: 0, oversized: 0 };
  const blocked = recallMemories(cwd, root, '之前的蓝线怎么接？', stats, (sid) => sid !== 's1');
  expect(blocked).toHaveLength(0);
  expect(stats.unavailable).toBeGreaterThan(0);
});

it('delivers resolved decision in both normal and structured prompts, and revokes on source loss or isolation', async () => {
  let allowS1 = true;
  const { cwd, store, room, calls } = makeRoom({
    adapterKind: 'openai-api',
    canReadMemorySource: (sid) => (sid === 's1' ? allowS1 : true),
  });

  const m1: Message = { id: 'm1', role: 'user', senderId: 'u', senderName: 'User', timestamp: 1, seq: 1, content: '订单导入走蓝线' };
  const m2: Message = { id: 'm2', role: 'user', senderId: 'u', senderName: 'User', timestamp: 2, seq: 2, content: '订单导入改走绿线' };
  store.appendMessage('s1', m1);
  store.appendMessage('s2', m2);

  // Unrelated pinned constraint must be preserved
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-pin-1',
    type: 'constraint',
    pinned: true,
    content: '禁止跳过类型检查',
  });
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-blue-1',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入走蓝线',
    aliases: ['蓝线'],
  }, evidence('s1', m1));
  const blue = readMemories(cwd).list(root).find(e => e.type === 'decision')!;
  changeMemory(cwd, root, {
    action: 'propose',
    requestId: 'req-green-1',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入改走绿线',
  }, evidence('s2', m2));
  const greenCand = readMemories(cwd).list(root).find(e => e.status === 'candidate')!;
  changeMemory(cwd, root, {
    action: 'resolveDecision',
    requestId: 'req-res-1',
    id: greenCand.id,
    revision: greenCand.revision,
    targetId: blue.id,
    targetRevision: blue.revision,
    resolution: 'supersede',
  });

  await room.sendUserMessage('之前的蓝线怎么接？ @one');
  expect(calls).toHaveLength(1);
  const firstCall = calls[0]!;
  expect(firstCall.prompt).toContain('订单导入改走绿线');
  expect(firstCall.prompt).toContain('禁止跳过类型检查');
  expect(firstCall.prompt).not.toContain('订单导入走蓝线');
  const firstStructuredText = [firstCall.structuredPrompt?.system ?? '', ...(firstCall.structuredPrompt?.messages ?? []).map(m => m.content)].join('\n');
  expect(firstStructuredText).toContain('订单导入改走绿线');
  expect(firstStructuredText).toContain('禁止跳过类型检查');
  expect(firstStructuredText).not.toContain('订单导入走蓝线');

  // Revoke access to s1: old alias hop is now unauthorized; pinned constraint remains
  allowS1 = false;
  await room.sendUserMessage('之前的蓝线怎么接？ @one');
  expect(calls).toHaveLength(2);
  const secondCall = calls[1]!;
  expect(secondCall.prompt).not.toContain('订单导入改走绿线');
  expect(secondCall.prompt).toContain('禁止跳过类型检查');
  const secondStructuredText = [secondCall.structuredPrompt?.system ?? '', ...(secondCall.structuredPrompt?.messages ?? []).map(m => m.content)].join('\n');
  expect(secondStructuredText).not.toContain('订单导入改走绿线');
});

it('excludes old summaries and native session on clean re-evaluation while keeping constraints and current decision', async () => {
  const { cwd, store, room, calls } = makeRoom({ adapterKind: 'codex' });
  saveProjectMemory(cwd, '旧版无引用摘要：之前决定走蓝线');
  room.setPinnedBrief('旧版交接摘要：蓝线方案');

  const m1: Message = { id: 'm1', role: 'user', senderId: 'u', senderName: 'User', timestamp: 1, seq: 1, content: '订单导入走绿线' };
  store.appendMessage('s1', m1);

  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-pin-clean',
    type: 'constraint',
    pinned: true,
    content: '必须保留审计日志',
  });
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-green-clean',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入走绿线',
  }, evidence('s1', m1));

  // Normal turn establishes native session and sees legacy projectMemory/pinnedBrief
  await room.sendUserMessage('订单导入怎么接？ @one');
  expect(calls).toHaveLength(1);
  expect(calls[0]!.prompt).toContain('旧版无引用摘要');
  expect(calls[0]!.prompt).toContain('旧版交接摘要');

  const userMsg = room.getMessages().find(m => m.role === 'user')!;
  await room.reEvaluateWithFreshSession(userMsg.seq, 'one');
  expect(calls).toHaveLength(2);
  const reevalCall = calls[1]!;
  expect(reevalCall.sessionId).toBeUndefined();
  expect(reevalCall.prompt).toContain('订单导入怎么接？');
  expect(reevalCall.prompt).toContain('必须保留审计日志');
  expect(reevalCall.prompt).toContain('订单导入走绿线');
  expect(reevalCall.prompt).not.toContain('旧版无引用摘要');
  expect(reevalCall.prompt).not.toContain('旧版交接摘要');
});

it('re-checks memory on retry so a superseded decision is not delivered on attempt 2', async () => {
  let blueId = '';
  let blueRev = 0;
  let retired = false;
  const { cwd, store, room, calls } = makeRoom({
    adapterKind: 'codex',
    onFirstError: (dir) => {
      if (retired) return;
      retired = true;
      changeMemory(dir, root, {
        action: 'retire',
        requestId: 'req-retire-mid',
        id: blueId,
        revision: blueRev,
      });
    },
  });
  const m1: Message = { id: 'm1', role: 'user', senderId: 'u', senderName: 'User', timestamp: 1, seq: 1, content: '订单导入走蓝线' };
  store.appendMessage('s1', m1);
  changeMemory(cwd, root, {
    action: 'create',
    requestId: 'req-retry-blue',
    type: 'decision',
    decisionKey: 'dec_order',
    content: '订单导入走蓝线',
  }, evidence('s1', m1));
  const blue = readMemories(cwd).list(root)[0]!;
  blueId = blue.id;
  blueRev = blue.revision;

  // Turn 1 establishes native session
  await room.sendUserMessage('你好 @one');
  // Turn 2 resumes native session, fails with 'session not found' while retiring blue, and retries cleanly
  await room.sendUserMessage('订单导入怎么接？ @one');
  expect(calls.length).toBeGreaterThanOrEqual(3);
  expect(calls.at(-1)!.prompt).not.toContain('订单导入走蓝线');
});
