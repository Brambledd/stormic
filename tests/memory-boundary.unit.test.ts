import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import * as memory from '../src/core/memory-store.js';
import type { AdapterInvokeRequest, AgentAdapter, TurnDiagnostics } from '../src/core/types.js';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive:true, force:true });
});

function fixture(canReadMemorySource?: (id:string) => boolean) {
  const cwd = mkdtempSync(join(tmpdir(),'memory-boundary-'));
  dirs.push(cwd);
  const calls: AdapterInvokeRequest[] = [];
  const adapter: AgentAdapter = {
    kind:'openai-api', capabilities:{ supportsReadOnly:true, supportsNativeResume:false },
    async checkAvailable() { return { ok:true }; },
    async *invoke(req) {
      calls.push(req);
      yield { type:'text_delta', text:'ok' };
      yield { type:'done' };
    },
  };
  const agent = { id:'one', name:'one', adapter:'openai-api', aliases:['@one'], role:'review', enabled:true };
  const store = new SessionStore(cwd);
  const room = new BrainstormRoom({ cwd, store, canReadMemorySource, config:{ ...DEFAULT_CONFIG, goalMemoryMode:'lead', agents:[agent] },
    adapters:new Map([['openai-api',adapter]]) });
  const source = { id:'m2', role:'user', senderId:'u', senderName:'You', timestamp:1, seq:1, content:'source' } as const;
  if (canReadMemorySource) store.appendMessage('alpha',source);
  memory.changeMemory(cwd,'primary',{ action:'create', requestId:'create-01', topics:['orders'], content:'DYNAMIC_MARK' },
    canReadMemorySource ? memory.evidence('alpha',source) : undefined);
  const { id, revision } = memory.readMemories(cwd).list('primary')[0]!;
  memory.changeMemory(cwd,'primary',{ action:'create', requestId:'create-02', type:'constraint', pinned:true, content:'PIN_MARK' });
  const attempts = () => room.getMessages().flatMap(m => (m.meta?.diagnostics as TurnDiagnostics | undefined)?.promptAttempts ?? []);
  return { room, calls, cwd, id, revision, attempts };
}

// Inject scenario flags at the turn boundary. The real assembler and adapter dispatch run unchanged.
it.each(['blind','strict','premortem','workflow','compact','worktree'])('skips lookup for %s', async kind => {
  const { room,calls,cwd,attempts } = fixture();
  const read = vi.spyOn(memory,'recallMemories');
  const execute = room['executeAgentTurn'].bind(room);
  const flags = {
    blind:{ independentReanswer:true }, strict:{}, premortem:{ phase:'goal:pre-mortem' },
    workflow:{ scenario:'workflow' }, compact:{ compacting:{ kind:'part',limit:500 }, taskInstruction:'compress' },
    worktree:{ cwdOverride:cwd },
  } as const;
  if (kind === 'strict') vi.spyOn(room,'strictBlind','get').mockReturnValue(true);
  room['executeAgentTurn'] = opts => execute({ ...opts,...flags[kind as keyof typeof flags] });
  await room.sendUserMessage('@one orders');
  expect(calls).toHaveLength(1);
  expect(read).not.toHaveBeenCalled();
  expect(JSON.stringify([calls[0]?.prompt,calls[0]?.structuredPrompt,attempts()])).not.toMatch(/PIN_MARK|DYNAMIC_MARK|memoryHits|memoryReason/);
});

it.each(['retire','edit','cancel'])('handles %s between assembly and invocation', async action => {
  const { room,cwd,calls,id,revision,attempts } = fixture();
  const validate = room['memoryBindingValid'].bind(room);
  let injected = false;
  room['memoryBindingValid'] = binding => {
    if (!injected && binding.memoryDelivery?.some(hit => hit.id === id)) {
      injected = true;
      if (action === 'cancel') room.abortCurrentWave();
      else memory.changeMemory(cwd,'primary',{ id, revision, requestId:'change-01',
        action:action === 'edit' ? 'edit' : 'retire', content:'NEW_MARK' });
    }
    return validate(binding);
  };
  await room.sendUserMessage('@one orders');
  expect(injected).toBe(true);
  if (action === 'cancel') {
    expect(calls).toHaveLength(0);
    expect(attempts()).toMatchObject([{ memoryStatus:'cancelled' }]);
  } else {
    expect(calls).toHaveLength(1);
    expect(JSON.stringify([calls[0]?.prompt,calls[0]?.structuredPrompt])).not.toContain('DYNAMIC_MARK');
    for (const text of [calls[0]!.prompt, JSON.stringify(calls[0]!.structuredPrompt)]) expect(text).toContain('PIN_MARK');
  }
});

it('preserves a valid constraint when a dynamic entry is revoked at the final send check', async () => {
  // Allow lookup and post-assembly checks. Revoke access just before dispatch.
  let checks = 0;
  const { room,calls,attempts } = fixture(() => ++checks <= 2);
  await room.sendUserMessage('@one orders');
  expect(checks).toBeGreaterThanOrEqual(3);
  expect(calls).toHaveLength(1);
  for (const text of [calls[0]!.prompt, JSON.stringify(calls[0]!.structuredPrompt)]) {
    expect(text).not.toContain('DYNAMIC_MARK');
    expect(text.includes('PIN_MARK'), 'unaffected pinned constraint must survive').toBe(true);
  }
  expect(attempts()).toMatchObject([{ memoryStatus:'completed', memoryHits:[{ pinned:true }] }]);
});

it.each(['no_match','budget','source','error'] as const)('reports %s without echoing the query', async reason => {
  const { room,attempts,calls,cwd } = fixture();
  if (reason === 'budget') memory.changeMemory(cwd,'primary',{ action:'create',requestId:'over-limit',content:'甲'.repeat(1180),reason:'乙'.repeat(460),type:'dead_end',topics:['probeunique'] });
  if (reason === 'error') vi.spyOn(memory,'recallMemories').mockImplementationOnce(() => { throw new Error('probeunique'); });
  if (reason === 'source') {
    const msg = { id:'m1', role:'user', senderId:'u', senderName:'You', timestamp:1, seq:1, content:'source' } as const;
    const store = new SessionStore(cwd);
    store.appendMessage('alpha',msg);
    memory.changeMemory(cwd,'primary',{action:'create',requestId:'source-01',content:'HIDDEN_MARK',topics:['probeunique']},memory.evidence('alpha',msg));
    vi.spyOn(room as unknown as { canReadMemorySource(id:string):boolean }, 'canReadMemorySource').mockReturnValue(false);
  }
  await room.sendUserMessage('@one probeunique');
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0]?.structuredPrompt)).not.toContain('HIDDEN_MARK');
  expect(attempts()).toMatchObject([{ memoryReason:reason, memoryStatus:'completed' }]);
  expect(JSON.stringify(attempts())).not.toContain('probeunique');
});
