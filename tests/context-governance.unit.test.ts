import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { buildCodexArgs } from '../src/adapters/codex.js';
import { alignCompactionPack, groupSourceTurns, planBatches, selectCompactionWindow } from '../src/core/compaction.js';
import { computeRoomContextHealth, summarizeCoverageGaps } from '../src/core/context-health.js';
import { buildHandoffBrief } from '../src/core/handoff-brief.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import type {
  AdapterInvokeRequest,
  AgentAdapter,
  BrainstormConfig,
  Message,
  SessionRecord,
} from '../src/core/types.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createRoomFixture(opts: {
  contextPolicy?: BrainstormConfig['contextPolicy'];
  contextBudgetChars?: number;
  handler?: (req: AdapterInvokeRequest) => AsyncGenerator<any> | string;
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'bs-ctx-gov-'));
  roots.push(cwd);
  const one = { id: 'one', name: 'Astra', adapter: 'codex' as const, aliases: ['@one'], role: 'engineer', enabled: true };
  const two = { id: 'two', name: 'Neon', adapter: 'agy' as const, aliases: ['@two'], role: 'reviewer', enabled: true };
  writeFileSync(
    join(cwd, 'brainstormic.config.json'),
    JSON.stringify({
      permissionMode: 'full',
      contextBudgetChars: opts.contextBudgetChars ?? 24_000,
      agents: [one, two],
      contextPolicy: opts.contextPolicy,
    }),
  );
  const { config } = loadConfig(cwd);
  const store = new SessionStore(cwd);
  const calls: AdapterInvokeRequest[] = [];
  const state = {
    oneUsed: 50_000,
    oneWindow: 100_000,
    oneCumulative: 100_000,
    twoProvideSample: false,
    replyText: 'ok',
  };

  const makeAdapter = (kind: 'codex' | 'agy'): AgentAdapter => ({
    kind,
    async checkAvailable() {
      return { ok: true };
    },
    async *invoke(req) {
      calls.push(req);
      if (opts.handler) {
        const res = opts.handler(req);
        if (typeof res === 'string') {
          yield { type: 'session_init', sessionId: req.sessionId ?? `${kind}-thread-${calls.length}` };
          yield { type: 'done', finalText: res };
          return;
        }
        yield* res;
        return;
      }
      const sid = req.sessionId ?? `${kind}-thread-${calls.length}`;
      yield { type: 'session_init', sessionId: sid };
      const text = req.prompt.includes('里程碑压缩')
        ? '## 已定结论与共识\n- 保留核心约定 (#1)\n## 关键文件与变更\n- src/core/room.ts\n## 已排除方案与避坑约束\n- 禁止破坏原文\n## 未决事项与下一步\n- 继续验证'
        : state.replyText;
      yield { type: 'text_delta', text };
      yield {
        type: 'done',
        usage: { inputTokens: state.oneCumulative, outputTokens: 500, totalTokens: state.oneCumulative + 500, cumulative: true },
        ...(kind === 'codex'
          ? { windowSample: { windowTokens: state.oneWindow, usedTokens: state.oneUsed, sampledAt: Date.now() } }
          : state.twoProvideSample
            ? { windowSample: { windowTokens: 100_000, usedTokens: 20_000, sampledAt: Date.now() } }
            : {}),
      };
    },
  });

  const adapters = new Map<string, AgentAdapter>([
    ['codex', makeAdapter('codex')],
    ['agy', makeAdapter('agy')],
  ]);

  const open = (existingSession?: SessionRecord) =>
    new BrainstormRoom({ config, cwd, store, existingSession, adapters: adapters as any });

  return { cwd, config, store, calls, state, open };
}

describe('P0 Context Governance', () => {
  it('changes only this room’s history budget and compacts at exactly 80%, never on rounded readings', async () => {
    const { open, config, calls } = createRoomFixture({ contextPolicy: { autoCompactIdleMs: 20 } });
    const messages: Message[] = Array.from({ length: 10 }, (_, i) => ({
      id: String(i), seq: i + 1, timestamp: i + 1, role: i % 2 ? 'agent' : 'user',
      senderId: i % 2 ? 'one' : 'user', senderName: i % 2 ? 'Astra' : 'You', content: 'a'.repeat(1920),
    }));
    const room = open({ ...open().exportSnapshotRecord(), messages });
    expect(() => room.setContextWindow(null, 7_999)).toThrow(RangeError);
    expect(() => room.setContextWindow(null, 256_001)).toThrow(RangeError);
    room.setContextWindow(null, 24_001);
    expect(room.getContextHealth().history).toMatchObject({
      uncompactedChars: 19_200, budgetUsageRatio: 0.8, needsCompaction: false,
    });
    expect(config.contextBudgetChars).toBe(24_000);
    expect(calls).toHaveLength(0);
    const compacted = new Promise<void>(resolve => room.onEvent(e => {
      if (e.type === 'session_compacted') resolve();
    }));
    room.setContextWindow(null, null);
    expect(room.getContextHealth().history).toMatchObject({
      autoCompactThreshold: 0.8, historyBudgetChars: 24_000, needsCompaction: true,
    });
    await compacted;
    expect(room.getCompaction()?.preserveBindings).toBe(true);
    await room.close();
  });

  it('requests a supported Codex window on resume and keeps the actual reading until the CLI reports again', async () => {
    const { open, cwd, config, state, store, calls } = createRoomFixture();
    const agent = config.agents[0]!;
    agent.model = 'fixture-model';
    agent.env = { CODEX_HOME: cwd };
    writeFileSync(join(cwd, 'models_cache.json'), JSON.stringify({ models: [{
      slug: agent.model, visibility: 'list', context_window: 272000, max_context_window: 872000,
      effective_context_window_percent: 95,
    }] }));
    state.oneWindow = 258400;
    const room = open();
    await room.sendUserMessage('@one start');
    const first = buildCodexArgs(calls[0]!, { isGitRepo: true });
    expect(first).toContain('model_auto_compact_token_limit=206720');
    expect(first.join(' ')).not.toContain('model_context_window=');
    expect(() => room.setContextWindow('two', 400000)).toThrow(RangeError);
    for (const value of [0, -1, 400000.5, 872001, NaN]) {
      expect(() => room.setContextWindow('one', value)).toThrow(RangeError);
    }
    room.setContextWindow('one', 400000);
    room.setContextWindow(null, 96000);
    expect(room.getContextHealth().agents[0]).toMatchObject({
      windowTokens: 258400, codexWindow: { requestedTokens: 400000, maxTokens: 872000, compactAtTokens: 304000 },
    });
    const id = room.sessionId;
    await room.close();
    const resumed = open(store.loadSession(id)!);
    expect(resumed.contextBudgetChars).toBe(96000);
    expect(open().getContextHealth().agents[0]?.codexWindow?.requestedTokens).toBeUndefined();
    // The provider may report less usable space than the local catalog predicts.
    state.oneWindow = 360000;
    await resumed.sendUserMessage('@one continue');
    const args = buildCodexArgs(calls[1]!, { isGitRepo: true });
    expect(args.slice(-7)).toEqual(['-c', 'model_context_window=400000', '-c',
      'model_auto_compact_token_limit=304000', 'resume', 'codex-thread-1', '-']);
    expect(resumed.getContextHealth().agents[0]).toMatchObject({
      windowTokens: 360000, codexWindow: { compactAtTokens: 288000 },
    });
    resumed.setContextWindow('one', null);
    expect(resumed.getContextHealth().agents[0]?.codexWindow?.compactAtTokens).toBe(206720);
    resumed.setContextPolicy({ autoCompact: false });
    await resumed.sendUserMessage('@one next');
    expect(buildCodexArgs(calls[2]!, { isGitRepo: true }).join(' ')).not.toMatch(/model_(context_window|auto_compact)/);
    expect(store.loadSession(id)?.meta.codexWindows).toBeUndefined();
    await resumed.close();
  });

  it('enables autoCompact by default in config policy', () => {
    const { config } = createRoomFixture();
    expect(config.contextPolicy).toMatchObject({
      dynamicBudget: true,
      autoHandoff: true,
      autoRecall: true,
      autoCompact: true,
      autoCompactIdleMs: 60_000,
      autoCompactMaxCalls: 6,
    });
  });

  it('keeps high window warning and persistent gaps visible after another member speaks and delta drops 0', async () => {
    const { open, state } = createRoomFixture({
      contextPolicy: { autoCompact: false, autoHandoff: false, dynamicBudget: false },
    });
    const seedRoom = open();
    const messages: Message[] = Array.from({ length: 20 }, (_, i) => ({
      id: `m-${i + 1}`,
      seq: i + 1,
      role: i % 2 === 0 ? 'user' : 'agent',
      senderId: i % 2 === 0 ? 'user' : 'one',
      senderName: i % 2 === 0 ? 'You' : 'Astra',
      content: `turn-${i + 1} ` + 'a'.repeat(3000),
      timestamp: i + 1,
    }));
    const room = open({ ...seedRoom.exportSnapshotRecord(), messages });

    // Member one hits 90% window and accumulates omitted history gaps on initial load.
    state.oneUsed = 90_000;
    state.oneCumulative = 23_000_000;
    await room.sendUserMessage('@one check status');

    // Member one gets a clean 0-drop delta turn (still 90% window, still has legacy gaps).
    await room.sendUserMessage('@one follow up');

    // Member two (no window telemetry) speaks last.
    await room.sendUserMessage('@two review');

    const health = room.getContextHealth();
    const oneHealth = health.agents.find((a) => a.agentId === 'one')!;
    const twoHealth = health.agents.find((a) => a.agentId === 'two')!;

    // Window alert must NOT be overwritten by member two's reply.
    expect(health.needsAttention).toBe(true);
    expect(health.attentionReason).toBe('window');
    expect(health.attentionPercent).toBe(90);

    // Member one keeps measured 90% AND persistent legacy gaps despite 0-drop delta turn.
    expect(oneHealth.confidence).toBe('measured');
    expect(oneHealth.usageRatio).toBeCloseTo(0.9, 2);
    expect(oneHealth.gapCount).toBeGreaterThanOrEqual(8);

    // Member two has no window sample -> explicitly unknown, never 0%.
    expect(twoHealth.confidence).toBe('unknown');
    expect(twoHealth.usageRatio).toBeUndefined();

    // Lowering window to 33% with 23M cumulative tokens must NOT trigger a false window warning,
    // while persistent gaps still keep attention active.
    state.oneUsed = 33_000;
    await room.sendUserMessage('@one normal');
    const healthAfter = room.getContextHealth();
    const oneAfter = healthAfter.agents.find((a) => a.agentId === 'one')!;
    expect(oneAfter.usageRatio).toBeCloseTo(0.33, 2);
    expect(oneAfter.cumulativeTokens).toBeGreaterThan(20_000_000);
    expect(healthAfter.attentionReason).not.toBe('window');
    expect(oneAfter.gapCount).toBeGreaterThanOrEqual(8);
    expect(healthAfter.needsAttention).toBe(true);

    await room.close();
  });

  it('aligns compaction cutoffs to whole Q&A turn pairs and advances multi-stage until cold-start drops hit 0', async () => {
    const messages: Message[] = [];
    for (let turn = 1; turn <= 18; turn += 1) {
      messages.push({
        id: `u-${turn}`,
        seq: (turn - 1) * 2 + 1,
        role: 'user',
        senderId: 'user',
        senderName: 'You',
        content: `question-${turn} ` + 'q'.repeat(1600),
        timestamp: turn * 10,
      });
      messages.push({
        id: `a-${turn}`,
        seq: (turn - 1) * 2 + 2,
        role: 'agent',
        senderId: 'one',
        senderName: 'Astra',
        content: `answer-${turn} ` + 'a'.repeat(1600),
        timestamp: turn * 10 + 1,
      });
    }

    // Verify turn grouping & alignment never split a user prompt from its reply.
    const groups = groupSourceTurns(messages);
    expect(groups).toHaveLength(18);
    const windowSel = selectCompactionWindow(messages, 24_000, { preserveRecentTurns: 3, targetKeepRatio: 0.6 });
    expect(windowSel.preservedTurns).toBe(3);
    expect(windowSel.eligible.at(-1)?.role).toBe('agent');

    // Verify alignCompactionPack steps back when a batch pack stops on a user prompt.
    const rawPack = planBatches(windowSel.eligible, 8_000, '', { maxTurns: 0, maxTokens: 0 }, 500)!;
    const aligned = alignCompactionPack(windowSel.eligible, rawPack);
    expect(windowSel.eligible[aligned.count - 1]?.role).toBe('agent');

    // End-to-end multi-stage compaction in BrainstormRoom.
    const { open } = createRoomFixture({ contextPolicy: { autoCompact: false } });
    const seed = open();
    const room = open({ ...seed.exportSnapshotRecord(), messages });
    expect(room.getContextHealth().history.projectedDropped).toBeGreaterThan(0);

    const committed = await room.compactSession('one');
    expect(committed).not.toBeNull();
    // Cutoff must end on an agent reply, never splitting a Q&A pair.
    const cutMsg = room.getMessages().find((m) => m.seq === committed!.upToSeq);
    expect(cutMsg?.role).toBe('agent');

    const post = room.getContextHealth();
    expect(post.history.projectedDropped).toBe(0);
    expect(post.history.budgetUsageRatio).toBeLessThanOrEqual(0.8);
    await room.close();
  });

  it('decouples milestone compaction from healthy native bindings and preserves them across reload', async () => {
    const { open, store, calls } = createRoomFixture({ contextPolicy: { autoCompact: false } });
    const room = open();

    // Both members speak early; then only `one` stays up-to-date while `two` lags behind.
    await room.sendUserMessage('@two early check');
    for (let i = 0; i < 6; i += 1) {
      await room.sendUserMessage(`@one task-${i} ` + 'x'.repeat(1200));
    }

    const oneBefore = room.exportSnapshotRecord().agentStates.one!;
    const twoBefore = room.exportSnapshotRecord().agentStates.two!;
    expect(oneBefore.sessionId).toBeTruthy();
    expect(twoBefore.sessionId).toBeTruthy();

    // Default decoupled compaction preserves healthy `one` (lastSeenSeq >= upToSeq) and resets lagging `two`.
    const c = await room.compactSession('one');
    expect(c).not.toBeNull();
    expect(c?.preserveBindings).toBe(true);
    expect(c?.resetAgentIds).toContain('two');
    expect(c?.resetAgentIds ?? []).not.toContain('one');

    const afterLive = room.exportSnapshotRecord();
    expect(afterLive.agentStates.one?.sessionId).toBe(oneBefore.sessionId);
    expect(afterLive.agentStates.two?.sessionId).toBeUndefined();

    // Reload from JSONL journal: healthy `one` must survive restart while `two` stays reset.
    const reloadedRecord = store.loadSession(room.sessionId)!;
    const restored = open(reloadedRecord);
    expect(restored.getCompaction()?.id).toBe(c!.id);
    expect(restored.exportSnapshotRecord().agentStates.one?.sessionId).toBe(oneBefore.sessionId);
    expect(restored.exportSnapshotRecord().agentStates.two?.sessionId).toBeUndefined();

    // Healthy `one` resumes its original native thread without re-injecting the milestone summary.
    const callsBefore = calls.length;
    await restored.sendUserMessage('@one continue');
    expect(calls[callsBefore]?.sessionId).toBe(oneBefore.sessionId);
    expect(calls[callsBefore]?.prompt).not.toContain('前序阶段里程碑压缩摘要');

    // Reset `two` cold-starts with the new milestone summary.
    const callsBeforeTwo = calls.length;
    await restored.sendUserMessage('@two rejoin');
    expect(calls[callsBeforeTwo]?.sessionId).toBeUndefined();
    expect(calls[callsBeforeTwo]?.prompt).toContain('前序阶段里程碑压缩摘要');

    await room.close();
    await restored.close();
  });

  it('builds deterministic structured handoff brief and executes queued single-member handoff without touching peers', async () => {
    const { open, calls, state } = createRoomFixture({ contextPolicy: { autoCompact: false, autoHandoff: false } });
    const room = open();

    state.replyText = 'implemented parser\n<commit-notes>[{"files":["src/core/room.ts"],"summary":"实现结构化交接"}]</commit-notes>';
    await room.sendUserMessage('@one implement handoff');
    await room.sendUserMessage('@two peer check');

    const oneBefore = room.exportSnapshotRecord().agentStates.one!;
    const twoBefore = room.exportSnapshotRecord().agentStates.two!;

    expect(room.queueAgentHandoff('one', true)).toBe(true);
    expect(room.getContextHealth().agents.find((a) => a.agentId === 'one')?.pendingHandoff).toBe(true);

    const idxBefore = calls.length;
    state.replyText = 'continued on fresh thread';
    await room.sendUserMessage('@one continue next step');

    // `one` switched to a fresh thread with deterministic structured brief; `two` is untouched.
    expect(calls[idxBefore]?.sessionId).toBeUndefined();
    expect(calls[idxBefore]?.prompt).toContain('[任务交接]');
    expect(calls[idxBefore]?.prompt).toContain('implemented parser');
    expect(room.exportSnapshotRecord().agentStates.one?.sessionId).not.toBe(oneBefore.sessionId);
    expect(room.exportSnapshotRecord().agentStates.one?.pendingHandoff).toBeUndefined();
    expect(room.exportSnapshotRecord().agentStates.two?.sessionId).toBe(twoBefore.sessionId);

    // Direct unit check on buildHandoffBrief with commitNotes, workspaceChanges, verify report, and cap <= 1600 chars.
    const syntheticMsgs: Message[] = [
      ...room.getMessages(),
      {
        id: 'm-commit',
        seq: 50,
        role: 'agent',
        senderId: 'one',
        senderName: 'Astra',
        content: 'completed context governance',
        timestamp: Date.now(),
        meta: {
          commitNotes: [{ files: ['src/core/room.ts'], summary: '实现结构化交接与解耦压缩' }],
          workspaceChanges: {
            checkpointId: 'cp1',
            changedFiles: 1,
            added: ['src/core/context-health.ts'],
            modified: ['src/core/room.ts'],
            deleted: [],
            insertions: 10,
            deletions: 2,
          },
        },
      },
      {
        id: 'm-verify',
        seq: 51,
        role: 'system',
        senderId: 'verifier',
        senderName: 'Verifier',
        phase: 'verify:report',
        content: 'typecheck ok',
        timestamp: Date.now(),
        meta: {
          verification: {
            id: 'v1',
            name: 'typecheck',
            command: 'npm run typecheck',
            ok: true,
            exitCode: 0,
            durationMs: 1200,
            output: 'ok',
            timestamp: Date.now(),
          },
        },
      },
    ];
    const brief = buildHandoffBrief({
      messages: syntheticMsgs,
      handoffSource: syntheticMsgs.find((m) => m.seq === 50)!,
      agentId: 'one',
      maxChars: 1600,
    });
    expect(brief.length).toBeLessThanOrEqual(1600);
    expect(brief).toContain('[任务交接]');
    expect(brief).toContain('src/core/room.ts');
    expect(brief).toContain('src/core/context-health.ts');
    expect(brief).toContain('typecheck: 通过');

    await room.close();
  });

  it('pauses auto background compaction after two consecutive failures at the same boundary', async () => {
    let failCount = 0;
    const { open } = createRoomFixture({
      contextPolicy: { autoCompact: true, autoCompactIdleMs: 15, autoCompactMaxCalls: 6 },
      handler: (req) => {
        if (req.prompt.includes('里程碑压缩')) {
          failCount += 1;
          return (async function* () {
            throw new Error('simulated compactor outage');
          })();
        }
        return 'ok';
      },
    });
    const seed = open();
    const messages: Message[] = Array.from({ length: 16 }, (_, i) => ({
      id: `fail-${i + 1}`,
      seq: i + 1,
      role: i % 2 === 0 ? 'user' : 'agent',
      senderId: i % 2 === 0 ? 'user' : 'one',
      senderName: i % 2 === 0 ? 'You' : 'Astra',
      content: `fail-turn-${i + 1} ` + 'f'.repeat(2200),
      timestamp: i + 1,
    }));
    const room = open({ ...seed.exportSnapshotRecord(), messages });

    // Trigger two idle cycles that fail at boundary #0.
    await room.sendUserMessage('@one turn 1');
    await new Promise((r) => setTimeout(r, 60));
    await room.sendUserMessage('@one turn 2');
    await new Promise((r) => setTimeout(r, 60));

    expect(failCount).toBe(2);
    expect(room.getContextHealth().history.autoCompactPausedReason).toContain('连续失败两次已暂停');

    // A third idle cycle must NOT keep burning calls at the same boundary.
    await room.sendUserMessage('@one turn 3');
    await new Promise((r) => setTimeout(r, 60));
    expect(failCount).toBe(2);

    await room.close();
  });

  it('runs auto background compaction on idle and immediately yields to new user messages without blocking or leaking drafts', async () => {
    let maintenanceStarted!: () => void;
    const maintenanceReady = new Promise<void>((r) => { maintenanceStarted = r; });
    let maintenanceAborted = false;

    const { open } = createRoomFixture({
      contextPolicy: { autoCompact: true, autoCompactIdleMs: 25, autoCompactMaxCalls: 6 },
      handler: (req) => {
        if (req.prompt.includes('里程碑压缩')) {
          return (async function* () {
            maintenanceStarted();
            await new Promise<void>((resolve) => {
              if (req.signal?.aborted) {
                maintenanceAborted = true;
                return resolve();
              }
              req.signal?.addEventListener('abort', () => {
                maintenanceAborted = true;
                resolve();
              }, { once: true });
            });
            yield { type: 'error', message: 'aborted' };
          })();
        }
        return 'user-reply-ok';
      },
    });

    const seed = open();
    const messages: Message[] = Array.from({ length: 20 }, (_, i) => ({
      id: `bg-${i + 1}`,
      seq: i + 1,
      role: i % 2 === 0 ? 'user' : 'agent',
      senderId: i % 2 === 0 ? 'user' : 'one',
      senderName: i % 2 === 0 ? 'You' : 'Astra',
      content: `bg-turn-${i + 1} ` + 'z'.repeat(2400),
      timestamp: i + 1,
    }));
    const room = open({ ...seed.exportSnapshotRecord(), messages });

    // Kick off a quick turn so the idle timer schedules background compaction.
    await room.sendUserMessage('@one trigger idle');
    await maintenanceReady;

    // While background maintenance is running, room must NOT appear busy to user input.
    expect(room.isBusy).toBe(false);
    expect(room.getContextHealth().history.maintenanceRunning).toBe(true);

    // User sends a new message -> background maintenance yields immediately and user turn runs normally.
    const accepted = room.acceptUserMessage('@one urgent user question');
    const dispatchRes = await accepted.completion;
    expect(dispatchRes.mode).toBe('started');

    expect(maintenanceAborted).toBe(true);
    expect(room.getMessages().at(-1)?.content).toBe('user-reply-ok');
    // No aborted maintenance draft messages leaked into the timeline.
    expect(room.getMessages().some((m) => m.meta?.compactionOutput)).toBe(false);

    await room.close();
  });

  it('auto-compacts in background when left idle and preserves healthy native thread', async () => {
    const { open } = createRoomFixture({
      contextPolicy: { autoCompact: true, autoCompactIdleMs: 25, autoCompactMaxCalls: 6 },
    });
    const seed = open();
    const messages: Message[] = Array.from({ length: 16 }, (_, i) => ({
      id: `auto-${i + 1}`,
      seq: i + 1,
      role: i % 2 === 0 ? 'user' : 'agent',
      senderId: i % 2 === 0 ? 'user' : 'one',
      senderName: i % 2 === 0 ? 'You' : 'Astra',
      content: `auto-turn-${i + 1} ` + 'w'.repeat(2200),
      timestamp: i + 1,
    }));
    const room = open({ ...seed.exportSnapshotRecord(), messages });

    const compacted = new Promise<void>((resolve) => {
      room.onEvent((e) => {
        if (e.type === 'session_compacted') resolve();
      });
    });

    await room.sendUserMessage('@one start');
    const threadBefore = room.exportSnapshotRecord().agentStates.one?.sessionId;
    expect(threadBefore).toBeTruthy();

    await compacted;
    expect(room.getCompaction()).toBeDefined();
    expect(room.getCompaction()?.preserveBindings).toBe(true);
    expect(room.exportSnapshotRecord().agentStates.one?.sessionId).toBe(threadBefore);

    // Summarized gaps at or before compaction boundary no longer count as active gaps.
    const gapSum = summarizeCoverageGaps(
      { through: 20, gaps: [{ start: 1, end: 10, kind: 'omitted', recallable: true }] },
      room.getCompaction()!.upToSeq,
    );
    expect(gapSum.summarizedGapCount).toBeGreaterThan(0);

    await room.close();
  });
});
