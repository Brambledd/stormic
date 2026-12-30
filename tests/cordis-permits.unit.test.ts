import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { BrainstormRoom } from '../src/core/room.js';
import type { AdapterKind, AgentAdapter, PermissionMode, WorkspaceConcurrencyMode } from '../src/core/types.js';
import { WorkspaceCoordinator } from '../src/core/workspace-coordinator.js';

function fixture(mode: WorkspaceConcurrencyMode, permission: PermissionMode, holdFirst?: Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'stormic-permits-'));
  const coordinator = new WorkspaceCoordinator({ mode });
  const calls: {
    kind: AdapterKind; id: string; permissionMode: PermissionMode; allowEdit: boolean; writers: string[];
  }[] = [];
  const adapter = (kind: AdapterKind): AgentAdapter => ({
    kind,
    async checkAvailable() { return { ok: true }; },
    async *invoke({ agent, permissionMode, allowEdit }) {
      const writers = coordinator.getActiveWriters().map(w => w.sessionId);
      calls.push({ kind, id: agent.id, permissionMode, allowEdit, writers });
      if (calls.length === 1) await holdFirst;
      yield { type: 'done', finalText: 'ok' };
    },
  });
  const adapters = new Map([adapter('codex'), adapter('dsh'), adapter('custom-cli')].map(a => [a.kind, a]));
  function createRoom(sessionId: string) {
    const room = new BrainstormRoom({
      cwd, sessionId, adapters, workspaceCoordinator: coordinator,
      config: {
        ...DEFAULT_CONFIG, workspaceConcurrency: mode, contextPolicy: { autoCompact: false },
        agents: ['alpha', 'beta'].map(id => ({
          id, name: id, aliases: ['@' + id], role: 'review', enabled: true, adapter: 'codex',
        })),
      },
    });
    room.setPermissionMode(permission);
    return room;
  }
  const a = createRoom('a');
  const b = createRoom('b');
  onTestFinished(async () => {
    await Promise.all([a.close(), b.close()]);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  return { a, b, coordinator, calls };
}

// The last two columns are the active writer rooms at adapter entry in A and B.
it.each([
  ['serial', 'read-only', 'none', [], []],
  ['shared', 'read-only', 'none', [], []],
  ['serial', 'edit', 'workspace', ['a'], ['b']],
  ['serial', 'full', 'workspace', ['a'], ['b']],
  ['shared', 'edit', 'room', ['a'], ['a', 'b']],
  ['shared', 'full', 'room', ['a'], ['a', 'b']],
] as const)('%s / %s coordinates same-room and cross-room turns', async (mode, permission, scope, local, remote) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { a, b, coordinator, calls } = fixture(mode, permission, gate);
  const first = a.dispatchUserMessage('@alpha 开始');
  let sameRoom: Promise<unknown> | undefined;
  let peer: Promise<unknown> | undefined;
  try {
    await expect.poll(() => calls).toHaveLength(1);
    sameRoom = a.dispatchUserMessage('@beta 同室复核');
    await expect.poll(() => calls).toHaveLength(2);
    expect(a.getTurns()[1]).toMatchObject({ agentId: 'beta', writeScope: 'none', effectivePermissionMode: 'read-only' });
    if (scope !== 'none') expect(coordinator.tryEnterExclusive('git', '提交').ok).toBe(false);

    peer = b.dispatchUserMessage('@alpha 跨室任务');
    if (scope === 'workspace') {
      expect(coordinator.getSnapshot().waitingWriters).toMatchObject([
        { sessionId: 'b', blockerSessionId: 'a', blockReason: 'workspace-serial' },
      ]);
      expect(calls).toHaveLength(2);
    } else {
      await expect.poll(() => calls).toHaveLength(3);
    }
  } finally {
    release();
    await Promise.all([first, sameRoom, peer]);
  }
  expect(calls).toMatchObject([
    { id: 'alpha', permissionMode: permission, allowEdit: scope !== 'none', writers: local },
    { id: 'beta', permissionMode: 'read-only', allowEdit: false, writers: local },
    { id: 'alpha', permissionMode: permission, allowEdit: scope !== 'none', writers: remote },
  ]);
  for (const room of [a, b]) {
    expect(room.getTurns()[0]).toMatchObject({ status: 'completed', writeScope: scope, overlapped: scope === 'room' });
  }
  expect(coordinator.hasActiveWork()).toBe(false);
});

it.each([
  ['serial', 'edit', 'workspace'],
  ['serial', 'full', 'workspace'],
  ['shared', 'edit', 'room'],
  ['shared', 'full', 'room'],
] as const)('%s / %s queues a same-room adapter without read-only support until it can write', async (mode, permission, scope) => {
  const { a, coordinator, calls } = fixture(mode, permission);
  a.getConfig().agents[1]!.adapter = 'custom-cli';
  const owner = coordinator.tryAcquireWritePermit({
    kind: 'agent', sessionId: a.sessionId, turnId: 'first', agentId: 'alpha', agentName: 'alpha',
  });
  if (!owner.ok) throw Error(owner.message);
  const pending = a.dispatchUserMessage('@beta 继续编辑');
  try {
    expect(coordinator.getWaitersForSession(a.sessionId)).toMatchObject([
      { agentId: 'beta', blockReason: 'room-writer', blockerAgentName: 'alpha' },
    ]);
    expect(calls).toHaveLength(0);
  } finally {
    coordinator.release(owner.permit.token);
    await pending;
  }
  expect(calls).toMatchObject([{ kind: 'custom-cli', permissionMode: permission, allowEdit: true, writers: ['a'] }]);
  expect(a.getTurns()).toMatchObject([{ writeScope: scope, status: 'completed' }]);
  expect(coordinator.hasActiveWork()).toBe(false);
});

it.each(['read-only', 'edit', 'full'] as const)('blocks %s turns during an exclusive write and admits them after release', async permission => {
  const { b, coordinator, calls } = fixture('shared', permission);
  const operation = coordinator.tryEnterExclusive('git', '提交', 'a');
  if (!operation.ok) throw Error(operation.reason);
  try {
    await expect(b.dispatchUserMessage('@alpha 检查')).rejects.toThrow(/Git 写入/);
    expect(calls).toHaveLength(0);
    expect(b.getMessages()).toHaveLength(0);
  } finally {
    operation.release();
  }
  await b.dispatchUserMessage('@alpha 检查');
  expect(calls).toMatchObject([{ permissionMode: permission }]);
  expect(coordinator.hasActiveWork()).toBe(false);
});

it.each(['read-only', 'edit', 'full'] as const)('keeps a cross-room question read-only when switching adapters under %s', async permission => {
  const { a, calls, coordinator } = fixture('serial', permission);
  const member = a.getConfig().agents[0]!;
  await a.answerRoomQuestion('first', member.id, '复核');
  member.adapter = 'custom-cli';
  await expect(a.answerRoomQuestion('blocked', member.id, '复核')).rejects.toThrow(/跨室提问/);
  expect(calls).toHaveLength(1);
  expect(coordinator.hasActiveWork()).toBe(false);
  member.adapter = 'dsh';
  await a.answerRoomQuestion('retry', member.id, '复核');
  expect(calls).toMatchObject([
    { kind: 'codex', permissionMode: 'read-only', allowEdit: false, writers: [] },
    { kind: 'dsh', permissionMode: 'read-only', allowEdit: false, writers: [] },
  ]);
  expect(a.getConfig().permissionMode).toBe(permission);
});
