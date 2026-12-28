import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import { changeMemory, evidence, readMemories, recallMemories } from '../src/core/memory-store.js';
import { saveProjectMemory } from '../src/core/memory.js';
import type { AdapterInvokeRequest, AgentAdapter, TurnDiagnostics } from '../src/core/types.js';

const dirs: string[] = [];
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'goal-memory-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const title = '批量导入订单';
const failure = { action: 'create', requestId: 'failure-01', type: 'dead_end',
  topics: [title], content: 'FULL_READ_X', reason: 'PEAK_LIMIT_X', invalidationCondition: 'STREAM_RETEST_X' } as const;

it.each([239, 240])('keeps all %i characters through JSON escaping', n => {
  const cwd = workspace();
  const condition = '"\\'.repeat(40).padEnd(n - 4, '甲') + '末尾例外';
  changeMemory(cwd, 'primary', { ...failure, invalidationCondition: condition });
  expect(recallMemories(cwd, 'primary', title)[0]?.line).toContain(JSON.stringify(condition));
});

it('rejects 241 characters without altering the active version', () => {
  const cwd = workspace();
  changeMemory(cwd, 'primary', failure);
  const { id, revision } = readMemories(cwd).list('primary')[0]!;
  expect(() => changeMemory(cwd, 'primary', { action: 'edit', id, revision,
    requestId: 'edit-long', invalidationCondition: '甲'.repeat(237) + '末尾例外' })).toThrow();
  expect(readMemories(cwd).list('primary')[0]).toMatchObject({ id, revision, invalidationCondition: 'STREAM_RETEST_X' });
});

it('omits the entire oversized fact instead of shortening the evidence', () => {
  const cwd = workspace();
  changeMemory(cwd, 'primary', { ...failure, content: '甲'.repeat(1190), reason: '乙'.repeat(490) });
  expect(readMemories(cwd).search('primary', title)).toHaveLength(1);
  expect(recallMemories(cwd, 'primary', title)).toEqual([]);
});

it('does not manufacture a retry rule for an unverified opinion', () => {
  const cwd = workspace();
  changeMemory(cwd, 'primary', { ...failure, invalidationCondition: undefined, content: '必须放弃可行算法' });
  const line = recallMemories(cwd, 'primary', title)[0]!.line;
  expect(line).toContain('"必须放弃可行算法"');
  expect(line).not.toMatch(/勿重走|仅当此条件|先重新确认失败前提/);
  expect(line).toMatch(/历史意见.*未经实验核实/);
});

async function run(mode?: 'off' | 'lead', disabled = false, fail = false) {
  const cwd = workspace();
  const store = new SessionStore(cwd);
  saveProjectMemory(cwd, 'DOC_PROBE');
  const msg = { id:'m1', role:'user', senderId:'u', senderName:'You', timestamp:1, seq:1, content:'source-probe' } as const;
  store.appendMessage('alpha', msg);
  changeMemory(cwd, 'primary', failure);
  changeMemory(cwd, 'primary', { action:'create', requestId:'lesson-01', type:'lesson', content:'CHUNK_X', topics:[title] });
  changeMemory(cwd, 'primary', { action:'create', requestId:'pinned-01', type:'constraint', pinned:true, content:'PIN_X' });
  changeMemory(cwd, 'other', { ...failure, requestId:'foreign-01', content:'FOREIGN_X' });
  changeMemory(cwd, 'primary', { action:'create', requestId:'unrelated-01', content:'UNRELATED_X', topics:['BOARD_PROBE'] });
  changeMemory(cwd, 'primary', { action:'create', requestId:'stale-01', content:'STALE_X', topics:[title] }, evidence('alpha', msg));
  writeFileSync(store.getSessionPath('alpha'), '');
  const calls: AdapterInvokeRequest[] = [];
  const adapter: AgentAdapter = {
    kind:'openai-api', capabilities:{ supportsReadOnly:true, supportsNativeResume:false },
    async checkAvailable() { return { ok:true }; },
    async *invoke(req) {
      calls.push(req);
      if (fail) throw new Error('TEST_INVOKE_FAILURE');
      const ops = calls.length === 1 ? {
        blackboard:{ best:{ label:'BOARD_PROBE', metric:'0' } },
        tasks:[{ op:'create', id:'t1', kind:'read', title, assignee:'worker', instruction:'INSTRUCTION_PROBE' }],
        decision:{ action:'continue', reason:'核对' },
      } : { tasks:[], decision:{ action:'complete', reason:'完成' } };
      const text = req.agent.id === 'worker' ? 'WORKER_PROBE' : '计划\n<team-ops>' + JSON.stringify(ops) + '</team-ops>';
      yield { type:'text_delta', text };
      yield { type:'done' };
    },
  };
  const config = { ...DEFAULT_CONFIG, ...(mode ? { goalMemoryMode:mode } : {}),
    agents:['lead','worker'].map(id => ({ id, name:id, aliases:['@'+id], role:id, enabled:true, adapter:'openai-api' })) };
  const room = new BrainstormRoom({ cwd, store, config, adapters:new Map([['openai-api', adapter]]) });
  if (disabled) room.setProjectMemoryEnabled(false);
  const result = await room.startGoal({ title, goal:'已支持流式解析', leadId:'lead', memberIds:['worker'], allowWrite:false, maxTurns:6 });
  const attempts = room.getMessages().flatMap(m => (m.meta?.diagnostics as TurnDiagnostics | undefined)?.promptAttempts ?? []);
  return { calls, result, attempts };
}

it.each([
  [undefined, false], ['off', false], ['lead', true], ['lead', false],
] as const)('mode %s with disabled=%s respects scope in both prompt formats', async (mode, disabled) => {
  const { calls, result } = await run(mode, disabled);
  expect(result.status).toBe('completed');
  expect(calls.map(c => c.agent.id)).toEqual(['lead','worker','lead']);
  for (const req of calls) {
    const s = req.structuredPrompt!;
    for (const text of [req.prompt, [s.system,...s.messages.map(m => m.content)].join('\n')]) {
      expect(text).not.toMatch(/FOREIGN_X|STALE_X|UNRELATED_X/);
      expect(text.includes('PIN_X')).toBe(!disabled);
      if (!disabled) expect(text).toContain('DOC_PROBE');
      if (req.agent.id === 'worker') expect(text).toContain('INSTRUCTION_PROBE');
      const direct = mode === 'lead' && !disabled && req.agent.id === 'lead';
      for (const marker of ['CHUNK_X','FULL_READ_X','PEAK_LIMIT_X','STREAM_RETEST_X']) {
        expect(text.includes(marker), marker).toBe(direct);
      }
    }
  }
});

it('records completed attempts with scoped metadata and no query text', async () => {
  const { attempts } = await run('lead');
  expect(attempts).toHaveLength(3);
  for (const [i, a] of attempts.entries()) {
    expect(a).toMatchObject({ memoryStatus:'completed' });
    expect(a.memoryHits).toHaveLength(i === 1 ? 1 : 3);
    expect(a.memoryHits?.filter(h => 'pinned' in h && h.pinned)).toHaveLength(1);
    expect(JSON.stringify(a)).not.toMatch(/批量导入订单|CHUNK_X|source-probe|STREAM_RETEST_X/);
  }
});

it('an invocation exception cannot count as successful delivery', async () => {
  const { attempts, calls } = await run('lead', false, true);
  expect(calls.length).toBeGreaterThan(0);
  expect(attempts).toHaveLength(calls.length);
  for (const attempt of attempts) expect(attempt).toMatchObject({ memoryStatus:'failed' });
});


it('binds each native retry to its own revision and terminal status', async () => {
  const cwd = workspace();
  changeMemory(cwd,'primary',failure);
  const { id } = readMemories(cwd).list('primary')[0]!;
  const calls: AdapterInvokeRequest[] = [];
  const adapter: AgentAdapter = {
    kind:'codex', capabilities:{ supportsNativeResume:true, supportsReadOnly:true },
    async checkAvailable() { return { ok:true }; },
    async *invoke(req) {
      calls.push(req);
      if (calls.length === 2) {
        changeMemory(cwd,'primary',{ action:'edit', id, revision:1, requestId:'retry-edit', content:'REVISED_X' });
        throw new Error('session expired');
      }
      yield { type:'session_init', sessionId:'session-' + calls.length };
      yield { type:'text_delta', text:'ok' };
      yield { type:'done' };
    },
  };
  const agent = { id:'one', name:'one', adapter:'codex', aliases:['@one'], role:'review', enabled:true };
  const room = new BrainstormRoom({ cwd, store:new SessionStore(cwd), config:{ ...DEFAULT_CONFIG, agents:[agent] },
    adapters:new Map([['codex',adapter]]) });
  await room.sendUserMessage('@one 预热');
  await room.sendUserMessage('@one ' + title);
  expect(calls).toHaveLength(3);
  expect(calls[1]?.prompt).toContain('FULL_READ_X');
  expect(calls[2]?.prompt).toContain('REVISED_X');
  expect(calls[2]?.prompt).not.toContain('FULL_READ_X');
  const diag = room.getMessages().at(-1)?.meta?.diagnostics as TurnDiagnostics;
  expect(diag.promptAttempts).toMatchObject([
    { memoryStatus:'failed', memoryHits:[{ id, revision:1 }] },
    { memoryStatus:'completed', memoryHits:[{ id, revision:2 }] },
  ]);
});

it('keeps unrelated pins when a source is revoked after assembly', async () => {
  const cwd = workspace();
  const store = new SessionStore(cwd);
  const msg = { id:'m2', role:'user', senderId:'u', senderName:'You', timestamp:1, seq:1, content:'source' } as const;
  store.appendMessage('alpha', msg);
  changeMemory(cwd, 'primary', failure, evidence('alpha', msg));
  changeMemory(cwd, 'primary', { action:'create', requestId:'pinned-02', type:'constraint', pinned:true, content:'PIN_SURVIVES' });
  const agent = { id:'one', name:'one', adapter:'openai-api', aliases:['@one'], role:'review', enabled:true };
  const calls: AdapterInvokeRequest[] = [];
  const adapter: AgentAdapter = {
    kind:'openai-api', async checkAvailable() { return { ok:true }; },
    async *invoke(req) {
      calls.push(req);
      yield { type:'text_delta', text:'ok' };
      yield { type:'done' };
    },
  };
  let checks = 0;
  const room = new BrainstormRoom({ cwd, store, config:{ ...DEFAULT_CONFIG, agents:[agent] },
    canReadMemorySource: () => ++checks === 1, adapters:new Map([['openai-api', adapter]]) });
  await room.sendUserMessage('@one ' + title);
  expect(calls).toHaveLength(1);
  for (const input of [calls[0]!.prompt, JSON.stringify(calls[0]!.structuredPrompt)]) {
    expect(input).not.toContain('FULL_READ_X');
    expect(input).toContain('PIN_SURVIVES');
  }
  const diag = room.getMessages().at(-1)?.meta?.diagnostics as TurnDiagnostics;
  expect(diag.promptAttempts).toMatchObject([{ memoryStatus:'completed', memoryHits:[{ pinned:true }] }]);
});
