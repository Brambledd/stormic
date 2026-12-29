import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assembleTurnPrompts } from '../src/core/context.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { changeMemory, memoryLog, readMemories, recallMemories, simulateRecall, evidence } from '../src/core/memory-store.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import type { AgentAdapter } from '../src/core/types.js';

const dirs: string[] = [];
function temp() {
  const cwd = mkdtempSync(join(tmpdir(), 'delivery-test-'));
  dirs.push(cwd);
  return cwd;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive:true, force:true});
});
const agent = {id:'one', name:'one', role:'review', aliases:['@one'], enabled:true, adapter:'openai-api' as const};
const query = '一次把所有航拍影像读进来拼接行吗';

it('isolates an observer failure from caller statistics and the direct result', () => {
  const cwd = temp();
  changeMemory(cwd,'primary',{requestId:'probe-pin',action:'create',type:'constraint',pinned:true,content:'Required'});
  const observer = vi.fn();
  const stats = {unavailable:0, oversized:0, conditionSkipped:false};
  const baseline = recallMemories(cwd,'primary',query);
  vi.spyOn(readMemories(cwd),'associations').mockImplementation(() => { throw Error('probe failure'); });
  expect(recallMemories(cwd,'primary',query,stats,()=>true,observer)).toEqual(baseline);
  expect(observer).not.toHaveBeenCalled();
  expect(stats).toEqual({unavailable:0,oversized:0,conditionSkipped:false});
});

it('skips a second search on non-risk turns and does not spend another permission check for a direct source', () => {
  const cwd = temp();
  const msg={id:'x',seq:1,role:'user' as const,senderId:'u',senderName:'U',timestamp:1,content:'航拍影像全量读取造成 OOM'};
  new SessionStore(cwd).appendMessage('origin',msg);
  changeMemory(cwd,'primary',{requestId:'permission-check',action:'create',type:'lesson',content:msg.content},evidence('origin',msg));
  const canRead=vi.fn(()=>true);
  const spy = vi.spyOn(readMemories(cwd),'search');
  const observe = vi.fn();
  recallMemories(cwd,'primary','这次要画什么',undefined,canRead,observe);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledWith(0,false);
  recallMemories(cwd,'primary',query,undefined,canRead,observe);
  expect(canRead).toHaveBeenCalledTimes(1);
  canRead.mockReturnValue(false);
  expect(recallMemories(cwd,'primary',query,undefined,canRead,observe)).toHaveLength(0);
  expect(canRead).toHaveBeenCalledTimes(2);
});

it('simulates both formats with the same final budget and never counts an evicted item', () => {
  const cwd = temp();
  changeMemory(cwd, 'primary', {requestId:'seed-pin',action:'create',type:'constraint',pinned:true,content:'PIN_A'});
  changeMemory(cwd, 'primary', {requestId:'seed-risk',action:'create',type:'lesson',content:'RISK_B 全量读取导致 OOM'});
  const before = readFileSync(memoryLog(cwd));
  const { selected } = simulateRecall(cwd, 'primary', query, () => true);
  expect(selected).toHaveLength(2);
  for (const optionalChars of [undefined, 0]) {
    const input = assembleTurnPrompts({
      agent, allAgents:[agent], messages:[], lastSeenSeq:0, hasNativeSession:false, permissionMode:'read-only',
      scenario:'free-pass', sessionState:'fresh', budgetChars:16000, memoryHits:selected, includeStructured:true, optionalChars,
    });
    for (const value of [input.prompt, JSON.stringify(input.structuredPrompt)]) {
      expect(value).toContain('PIN_A');
      expect(value.includes('RISK_B')).toBe(optionalChars === undefined);
    }
    expect(input.summary.memoryHits?.length).toBe(optionalChars === undefined ? 2 : 1);
  }
  expect(readFileSync(memoryLog(cwd))).toEqual(before);
});

it('keeps off → shadow → off inputs identical and counts only unambiguous new candidates', async () => {
  const cwd = temp();
  ['航拍影像拼接','档案索引','水费核对'].forEach((task,i) => {
    changeMemory(cwd,'primary',{action:'create',requestId:'incident-'+i,type:'lesson',content:task+'全量读取导致 OOM'});
  });
  const calls:unknown[]=[];
  const adapter:AgentAdapter = {
    kind:'openai-api', capabilities:{supportsNativeResume:false,supportsReadOnly:true},
    async checkAvailable(){return {ok:true};},
    async *invoke(req) {
      calls.push([req.prompt, req.structuredPrompt]);
      yield {type:'text_delta',text:'ok'};
      yield {type:'done',finalText:'ok'};
    },
  };
  const spy = vi.spyOn(readMemories(cwd), 'associations');
  for (const mode of ['off','shadow','off'] as const) {
    spy.mockClear();
    const room=new BrainstormRoom({cwd,store:new SessionStore(cwd),adapters:new Map([[adapter.kind,adapter]]),
      config:{...DEFAULT_CONFIG,associationMode:mode,agents:[agent]}});
    await room.sendUserMessage('@one '+query);
    expect(spy).toHaveBeenCalledTimes(mode === 'shadow' ? 1 : 0);
    expect(room.getAssociationStats()).toEqual({queries:mode === 'shadow'?1:0,candidates:0});
  }
  expect(calls).toHaveLength(3);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]).toEqual(calls[0]);
});

it('checks the source at every observation and drops expired observations completely', () => {
  const cwd = temp();
  const msg={id:'m',seq:1,role:'user' as const,senderId:'u',senderName:'U',timestamp:1,content:'全量读取导致 OOM'};
  new SessionStore(cwd).appendMessage('origin',msg);
  changeMemory(cwd,'primary',{requestId:'source-id',action:'create',type:'lesson',content:msg.content},evidence('origin',msg));
  const canRead=vi.fn(()=>true);
  expect(simulateRecall(cwd,'primary',query,canRead).selected).toHaveLength(1);
  canRead.mockReturnValue(false);
  expect(simulateRecall(cwd,'primary',query,canRead).selected).toHaveLength(0);
  canRead.mockClear();
  expect(simulateRecall(cwd,'primary',msg.content,canRead,0)).toMatchObject({timedOut:true,selected:[],direct:[]});
  expect(canRead).not.toHaveBeenCalled();
});

it('includes a serialized line at 1500 characters and skips it at 1501 without truncating', () => {
  const cwd = temp();
  const marker='生命周期测试';
  changeMemory(cwd,'primary',{requestId:'long-doc',action:'create',content:marker+'X'.repeat(1100),type:'lesson',reason:'X'});
  const [hit]=recallMemories(cwd,'primary',marker);
  const length=1500-hit!.line.length;
  for (const extra of [0,1]) {
    changeMemory(cwd,'primary',{action:'edit',id:hit!.id,revision:1+extra,requestId:'edit-length-'+extra,reason:'X'.repeat(length+extra)});
    const result=simulateRecall(cwd,'primary',marker,()=>true);
    expect(result.selected).toHaveLength(1-extra);
    expect(result.budgetDropped).toBe(extra);
    if(!extra) expect(result.selected[0]!.line.length+1).toBe(1500);
  }
});
