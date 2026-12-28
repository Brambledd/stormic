import { it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { changeMemory, evidence, memoryLog, readMemories, recallMemories } from '../src/core/memory-store.js';
import { BrainstormRoom } from '../src/core/room.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import type { AgentAdapter } from '../src/core/types.js';
import { SessionStore } from '../src/core/store.js';
import { saveProjectMemory } from '../src/core/memory.js';

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'decision-recall-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive:true,force:true}); });

it.each(['R731','R731 现在怎么接？','请复核ｒ７３１。','R731.','生产环境，r731 怎么办'])(
  'finds one endpoint before unrelated lexical hits consume the budget: %s', query => {
    const cwd = temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'first-old',content:'原编号 R731 走蓝线'});
    const old = readMemories(cwd).list('primary')[0]!;
    changeMemory(cwd,'primary',{action:'replace',requestId:'then-new',id:old.id,revision:1,content:'走绿线'});
    for (let i=0;i<5;i++) changeMemory(cwd,'primary',{action:'create',requestId:'noise-log-'+i,
      type:'lesson', topics:['现在怎么接','生产环境'],content:'怎么接的说明'+i+'长'.repeat(640)});
    const [first] = recallMemories(cwd,'primary',query);
    expect(first?.aliasId).toBe(old.id);
    expect(first?.line).toContain('当前有效');
    expect(first?.line).toContain('绿线');
    expect(first?.line).not.toMatch(/蓝线|已确认|历史意见/);
  });

it.each(['R7310','XR731','R731-v2','R731_test','r731.log','x/R731','R731‑1'])(
  'does not select similar codes from matching labels or wording: %s', code => {
    const cwd = temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'route-id',aliases:['R731'],topics:['订单导入'],content:'订单导入蓝线'});
    expect(recallMemories(cwd,'primary',code+' 订单导入现在怎么接？')).toEqual([]);
  });

it('rejects multiple visible endpoints even when one is a direct alias', () => {
  const cwd = temp();
  changeMemory(cwd,'primary',{action:'create',requestId:'old-code',content:'R731 蓝线'});
  const first = readMemories(cwd).list('primary')[0]!;
  changeMemory(cwd,'primary',{action:'replace',requestId:'new-code',id:first.id,revision:1,content:'绿线'});
  changeMemory(cwd,'primary',{action:'create',requestId:'collision',aliases:['R731'],content:'红线'});
  expect(recallMemories(cwd,'primary','R731')).toEqual([]);
});

it.each(['R7310','R732','x/R731','R731.log','R7310 prod environment','x'.repeat(1995)+' R7310'])(
  'does not fall back to a replacement by topic for a different code (%#)', token => {
    const cwd = temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'old-code',content:'PROD R731 走蓝线'});
    const old = readMemories(cwd).list('primary')[0]!;
    changeMemory(cwd,'primary',{action:'replace',requestId:'new-code',id:old.id,revision:1,
      content:'订单导入走绿线',topics:['订单导入']});
    expect(recallMemories(cwd,'primary',token+' 订单导入')).toEqual([]);
  });

it('recognizes a mixed-case project codename and preserves ordinary topic matches', () => {
  const cwd = temp();
  for (const [i,content] of ['Orion 走绿线','HELLO 教程','发票打印'].entries())
    changeMemory(cwd,'primary',{action:'create',requestId:'test-word-'+i,content});
  expect(recallMemories(cwd,'primary','Orion 怎么接？')[0]?.line).toContain('绿线');
  expect(recallMemories(cwd,'primary','hello 发票打印').map(h=>h.line)).toEqual([expect.stringContaining('发票打印')]);
});

it.each(['别用生产环境','not prod environment','不要在生产环境','排除 env=prod'])(
  'withholds negated environment %s', phrase => {
    const cwd=temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'only-prod',content:'R731 蓝线',appliesWhen:{dimension:'env',value:'prod'}});
    expect(recallMemories(cwd,'primary','R731 '+phrase)).toEqual([]);
  });

it.each(['R7310 要用 UTF8 吗','R7310 订单导入用 v2','R7310 要用 base64 吗','Orion.log','x/Orion','R7.log'])(
  'does not use technical terms or paths as alternative identifiers for %s', query => {
    const cwd=temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'tech-words',content:'R731 订单导入走蓝线，用 v2 处理 UTF8 和 base64',aliases:['Orion','R7']});
    expect(recallMemories(cwd,'primary',query)).toEqual([]);
  });

it.each(['发票打印需要base64编码吗','发票打印 src/file64.ts'])('retains a normal unrelated topic for %s',query=>{
  const cwd=temp();
  changeMemory(cwd,'primary',{action:'create',requestId:'topic-key',content:'用黑白',topics:['发票打印']});
  expect(recallMemories(cwd,'primary',query)[0]?.line).toContain('用黑白');
});

it('resolves alternating letter and digit codes without accepting a prefix',()=>{
  const cwd=temp();
  changeMemory(cwd,'primary',{action:'create',requestId:'mixed-id',content:'A2B7 使用绿线'});
  expect(recallMemories(cwd,'primary','A2B7 现在怎么接')[0]?.line).toContain('绿线');
  expect(recallMemories(cwd,'primary','A2B 现在怎么接')).toEqual([]);
});

it('does not use shared environment terms to bypass a denied old code', () => {
  const cwd = temp(), store = new SessionStore(cwd);
  const m = { id:'m',seq:1,role:'user' as const,senderId:'u',senderName:'U',timestamp:1,content:'原编号 R731'};
  store.appendMessage('source',m);
  changeMemory(cwd,'primary',{action:'create',requestId:'old-code',content:m.content},evidence('source',m));
  const first = readMemories(cwd).list('primary')[0]!;
  changeMemory(cwd,'primary',{action:'replace',requestId:'new-code',id:first.id,revision:1,content:'生产环境绿线'});
  expect(recallMemories(cwd,'primary','R731 生产环境',undefined,()=>false)).toEqual([]);
});

it('ranks a current decision above an old project file in both prompt formats', async () => {
  const cwd = temp(), calls:string[] = [];
  saveProjectMemory(cwd,'旧文件 R731 走蓝线');
  changeMemory(cwd,'primary',{action:'create',requestId:'route-code',content:'R731 走绿线'});
  const adapter:AgentAdapter = {
    kind:'openai-api', capabilities:{supportsNativeResume:false,supportsReadOnly:true},
    async checkAvailable(){return {ok:true};},
    async *invoke(req){
      calls.push(req.prompt,JSON.stringify(req.structuredPrompt));
      yield {type:'text_delta',text:'ok'};
      yield {type:'done',finalText:'ok'};
    },
  };
  const room = new BrainstormRoom({cwd,store:new SessionStore(cwd),adapters:new Map([[adapter.kind,adapter]]),
    config:{...DEFAULT_CONFIG,agents:[{id:'one',name:'one',role:'review',aliases:['@one'],enabled:true,adapter:adapter.kind}]}});
  await room.sendUserMessage('@one R731 现在怎么接？');
  expect(calls).toHaveLength(2);
  expect(JSON.parse(calls[1]!).system).toContain('以当前有效的项目决定为准');
  for (const text of calls) {
    expect(text).toContain('R731 走绿线');
    expect(text).toContain('以当前有效的项目决定为准');
    expect(text).not.toContain('[已确认项目记忆]');
  }
});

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
