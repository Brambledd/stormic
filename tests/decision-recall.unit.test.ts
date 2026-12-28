import { it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { changeMemory, evidence, memoryLog, readMemories, recallMemories } from '../src/core/memory-store.js';
import { BrainstormRoom } from '../src/core/room.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import type { AgentAdapter } from '../src/core/types.js';
import { SessionStore } from '../src/core/store.js';

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'decision-recall-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive:true,force:true}); });

it('applies visibility before the five-record cutoff', () => {
  const dir = temp(), store = new SessionStore(dir);
  for (let i=0;i<6;i++) {
    const id = 'source-'+i;
    const msg = {id, seq:1, role:'user' as const, senderId:'u',senderName:'User',timestamp:1,content:'订单导入 '+i};
    store.appendMessage(id,msg);
    changeMemory(dir,'primary',{action:'create',requestId:id,content:msg.content,topics:i?['订单导入']:[]},evidence(id,msg));
  }
  const stats = {unavailable:0,oversized:0};
  const hits = recallMemories(dir,'primary','订单导入',stats,id=>id==='source-0');
  expect(hits.map(h=>h.line)).toEqual([expect.stringContaining('订单导入 0')]);
  expect(stats.unavailable).toBe(5);
  expect(recallMemories(dir,'primary','订单导入')).toHaveLength(5);
});

it.each([
  ['生产环境。订单导入','prod'], ['订单导入，环境=测试','test'], ['订单导入 env=prod','prod'],
  ['订单导入',''], ['订单导入，环境=未知',''], ['订单导入 测试环境和生产环境',''],
  ['订单导入 生产环境以外',''], ['订单导入 非生产环境',''], ['订单导入 环境=生产线',''],
])('selects applicable decisions for %s', (query,want) => {
  const dir = temp();
  for (const value of ['prod','test']) changeMemory(dir,'primary',{action:'create',requestId:'route-'+value,
    decisionKey:'route',content:'订单导入 '+value,appliesWhen:{dimension:'env',value}});
  const hits = recallMemories(dir,'primary',query);
  expect(hits.map(h=>h.line)).toEqual(want?[expect.stringContaining('订单导入 '+want)]:[]);
});

it('checks the replacement endpoint condition on an alias-only match',()=>{
  const dir = temp();
  changeMemory(dir,'primary',{action:'create',requestId:'old-route',content:'R731'});
  const {id,revision}=readMemories(dir).list('primary')[0]!;
  changeMemory(dir,'primary',{action:'replace',requestId:'new-route',id,revision,content:'GREEN_ONLY',
    appliesWhen:{dimension:'region',value:'cn'}});
  expect(recallMemories(dir,'primary','R731 region=us')).toHaveLength(0);
  expect(recallMemories(dir,'primary','R731 region=cn')).toHaveLength(1);
});

it.each(['生产环境','测试环境','未指定环境'])('lead decision in both prompt formats: %s', async env => {
  const cwd = temp();
  for (const value of ['生产','测试']) changeMemory(cwd,'primary',{
    action:'create',requestId:value==='生产'?'route-prod':'route-test',decisionKey:'import',
    content:value==='生产'?'GREEN_ONLY':'BLUE_ONLY',topics:['订单导入'],appliesWhen:{dimension:'env',value},
  });
  const calls: string[][] = [];
  const adapter: AgentAdapter = {
    kind:'openai-api',capabilities:{supportsReadOnly:true,supportsNativeResume:false},
    async checkAvailable(){return {ok:true};},
    async *invoke(req) {
      calls.push([req.prompt,JSON.stringify(req.structuredPrompt)]);
      yield {type:'text_delta',text:'完成<team-ops>{"tasks":[],"decision":{"action":"complete","reason":"ok"}}</team-ops>'};
      yield {type:'done'};
    },
  };
  const room = new BrainstormRoom({cwd,store:new SessionStore(cwd),adapters:new Map([[adapter.kind,adapter]]),
    config:{...DEFAULT_CONFIG,goalMemoryMode:'lead',agents:['lead','worker'].map(id=>({
      id,name:id,role:id,aliases:['@'+id],enabled:true,adapter:adapter.kind,
    }))}});
  await room.startGoal({title:'订单导入',goal:env+'。走哪条线？',leadId:'lead',memberIds:['worker'],allowWrite:false,maxTurns:3});
  expect(calls.length).toBeGreaterThan(0);
  for (const text of calls[0]!) {
    expect(text.includes('GREEN_ONLY')).toBe(env==='生产环境');
    expect(text.includes('BLUE_ONLY')).toBe(env==='测试环境');
    if (env==='未指定环境') expect(text).toContain('请先确认环境');
  }
});

it.each([['生产','prod'],['prod','production'],['测试','test'],['测试环境','testing'],['ＰＲＯＤ','生产环境']])(
  'blocks equivalent environment writes: %s and %s', (a,b) => {
    const dir = temp();
    const put = (value:string,dimension:string) => changeMemory(dir,'primary',{
      action:'create',requestId:'request-'+(value===a?'first':'second'),decisionKey:'route',content:'路线 '+value,appliesWhen:{dimension,value},
    });
    put(a,'ENV');
    expect(()=>put(b,'ENV')).toThrow(/冲突/);
    expect(readMemories(dir).list('primary')).toHaveLength(1);
  });

it('withholds legacy collisions even on a single matching alias until manual retirement',()=>{
  const dir = temp();
  const create = (value:string,content:string) => changeMemory(dir,'primary',{
    action:'create',requestId:'create-'+value,decisionKey:'route',content,topics:[content],appliesWhen:{dimension:'env',value},
  });
  create('prod','ORIGINAL');
  const first = readMemories(dir).list('primary')[0]!;
  changeMemory(dir,'primary',{action:'replace',id:first.id,revision:first.revision,requestId:'replace-one',content:'CURRENT'});
  create('legacy','OTHER');
  create('test','UNRELATED');
  const file = memoryLog(dir);
  const legacy = readFileSync(file,'utf8').replace('"value":"legacy"','"value":"生产"');
  writeFileSync(file,legacy);
  const hits = (query:string)=>recallMemories(dir,'primary',query);
  expect(hits('CURRENT env=prod')).toHaveLength(0);
  expect(hits('ORIGINAL env=prod')).toHaveLength(0);
  expect(hits('UNRELATED env=test')).toHaveLength(1);
  expect(readFileSync(file,'utf8')).toBe(legacy);
  const other = readMemories(dir).list('primary').find(e=>e.content==='OTHER')!;
  changeMemory(dir,'primary',{action:'retire',requestId:'retire-other',id:other.id,revision:other.revision});
  expect(hits('ORIGINAL env=prod')[0]?.line).toContain('CURRENT');
});
