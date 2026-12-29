import { afterEach, expect, it } from 'vitest';
import { symlinkSync, appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { summarizeTokenBreakdown } from '../src/core/store.js';
import { AnalyticsStore } from '../src/core/analytics-store.js';
import { analyticsQuery, buildAnalyticsSummary, buildAnalyticsLedger, buildAnalyticsHeatmap, formatAnalyticsCsv } from '../src/core/analytics.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { createClaudeParseState, parseClaudeNdjsonEvent } from '../src/adapters/claude.js';
import { startWebServer } from '../src/web/server.js';
import { WorkspaceHub } from '../src/web/workspace-hub.js';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(),'stormic-stats-'));
  roots.push(root);
  mkdirSync(join(root,'.stormic','sessions'),{recursive:true});
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root,{recursive:true,force:true});
});
const journal = (root:string,id:string) => join(root,'.stormic','sessions',id+'.jsonl');
const now = Date.parse('2026-12-25T03:00:00Z');
function reply(id:string, seq:number, usage:unknown = {totalTokens:12}) {
  return {type:'message', message:{id,seq,role:'agent',senderId:'old',senderName:'=agent',content:'secret prompt',
    timestamp:now,meta:{turnId:id,usage,model:'GLM-5.4'}}};
}
function seed(root:string,id:string, rows:unknown[], forkSeq?:number) {
  const meta = { id,title:'@title',createdAt:now,updatedAt:now,cwd:root,
    ...(forkSeq ? {forkedFrom:{seq:forkSeq,sessionId:'parent'}} : {}) };
  writeFileSync(journal(root,id),[{type:'meta',meta},...rows].map(r=>JSON.stringify(r)).join('\n')+'\n');
}
const scan = (root:string, store = new AnalyticsStore()) => store.scan(root,'w','project',new AbortController().signal);
const query = (s='') => analyticsQuery(new URLSearchParams('tz=Asia/Shanghai&'+s),now);

it('deduplicates branches, reassigns orphaned history without new activity and honors late turn status',async()=>{
  const root = fixture(), store = new AnalyticsStore(), msg = reply('one',1);
  seed(root,'parent',[msg]);
  seed(root,'b',[msg],1);
  seed(root,'a',[msg],1);
  const [a,b] = await Promise.all([scan(root,store),scan(root,store)]);
  expect(a.rows).toEqual(b.rows);
  expect(a.rows).toMatchObject([{sessionId:'parent',inherited:false}]);
  unlinkSync(journal(root,'parent'));
  const orphan = await scan(root,store);
  expect(orphan.rows).toMatchObject([{sessionId:'a',inherited:true}]);
  expect(buildAnalyticsSummary(orphan.rows,[],query()).totals).toMatchObject({activeSessions:0,lastActiveAt:null,totalTokens:12});
  appendFileSync(journal(root,'a'),JSON.stringify(reply('two',2))+'\n');
  await scan(root,store);
  appendFileSync(journal(root,'a'),'{"type":"turn","turn":{"id":"two","status":"failed"}}\n');
  expect((await scan(root,store)).rows[1]?.status).toBe('failed');
  const cache = join(root,'.stormic','sessions','.analytics','a.json');
  expect(readFileSync(cache,'utf8')).not.toContain('secret prompt');
  writeFileSync(cache,'{');
  expect((await scan(root)).rows).toHaveLength(2);
  seed(root,'a',[]);
  expect((await scan(root,store)).rows).toHaveLength(1);
});

it('recovers partial records, excludes unknown cache semantics and reconciles filters, CSV and heatmap',async()=>{
  const root = fixture();
  seed(root,'p',[reply('a',1,{inputTokens:18000,cachedInputTokens:4500000,totalTokens:18600}),
    reply('b',2,{inputTokens:10,cachedInputTokens:20,cacheCreationTokens:10,cacheAccounting:'separate',totalTokens:45}),
    reply('c',3,null),reply('d',4,{totalTokens:5,quality:'partial'})]);
  const line = JSON.stringify(reply('e',5,{totalTokens:0}));
  appendFileSync(journal(root,'p'),line.slice(0,23));
  expect((await scan(root)).rows).toHaveLength(4);
  appendFileSync(journal(root,'p'),line.slice(23)+'\n');
  const {rows} = await scan(root);
  const q = query('period=custom&from=2026-12-25&to=2026-12-25&pageSize=2');
  const s = buildAnalyticsSummary(rows,[{id:'zero',name:'zero'}],q);
  expect(s.totals).toMatchObject({totalTokens:18650,calls:5,partial:1,reported:3,missing:1,coverage:.8,cacheHitRate:.5});
  expect(s.byAgent[0]).toMatchObject({calls:0});
  expect(s.byAgent[1]).toMatchObject({removed:true,activeDays:1});
  const ledger = buildAnalyticsLedger(rows,q);
  expect(ledger.totals).toEqual(s.totals);
  expect(ledger.rows).toHaveLength(2);
  expect(buildAnalyticsHeatmap(rows,q).days.find(d=>d.day===q.today)?.totalTokens).toBe(18650);
  expect(formatAnalyticsCsv(rows,q)).toContain("'=agent");
  expect(formatAnalyticsCsv(rows,q).split('\n')).toHaveLength(6);
  expect(buildAnalyticsSummary(rows,[],query('status=canceled')).totals.calls).toBe(0);
  expect(()=>query('period=custom&from=2026-02-30&to=2026-12-25')).toThrow();
});

it('does not follow redirected session directories, write through cache junctions or mix old and new data', async () => {
  const root = fixture(), outside = fixture();
  seed(root,'only',[reply('one',1)]);
  const external = join(outside,'.stormic','sessions');
  const active = join(root,'.stormic','sessions');
  symlinkSync(external,join(active,'.analytics'),'junction');
  expect((await scan(root)).rows).toHaveLength(1);
  expect(existsSync(join(external,'only.json'))).toBe(false);
  mkdirSync(join(root,'.brainstormic'));
  expect((await scan(root)).rows).toHaveLength(0);
  symlinkSync(external,join(root,'.brainstormic','sessions'),'junction');
  await expect(scan(root)).rejects.toThrow('Unsafe session folder');
});

it('handles aborts, UTC boundaries, overlapping workspaces and known zero cache reads',async()=>{
  const root = fixture(), store = new AnalyticsStore();
  seed(root,'zero',[reply('known',1,{inputTokens:10,cachedInputTokens:0,cacheAccounting:'included',totalTokens:10})]);
  const controller = new AbortController();
  const canceled = store.scan(root,'w','project',controller.signal);
  const active = scan(root,store);
  controller.abort();
  await expect(canceled).rejects.toThrow();
  const {rows} = await active;
  const source = [rows[0]!,{...rows[0]!,workspaceId:'w2',timestamp:now-86400000}];
  const summary = buildAnalyticsSummary(source,[],query('period=24h'));
  expect(summary.totals).toMatchObject({calls:1,cacheHitRate:0,activeSessions:1});
  expect(buildAnalyticsSummary(source,[],query()).totals).toMatchObject({calls:2,activeSessions:2});
  const pacific = analyticsQuery(new URLSearchParams('tz=America/Los_Angeles&period=today'),now);
  expect(pacific.today).toBe('2026-12-24');
  expect(buildAnalyticsSummary(source,[],pacific).totals.calls).toBe(1);
});

it('counts AGY reads once across every display and leaves provider accounting untouched', async () => {
  const root = fixture();
  const agy = reply('agy',1,{inputTokens:192432,outputTokens:30415,cachedInputTokens:2742966,totalTokens:222847});
  Object.assign(agy.message.meta,{diagnostics:{command:'C:\\bin\\agy.cmd'}});
  const explicit = reply('current',2,{inputTokens:100,outputTokens:10,cachedInputTokens:90,totalTokens:110,cacheAccounting:'separate'});
  Object.assign(explicit.message.meta,{adapter:'agy'});
  const included = reply('included',3,{inputTokens:100,outputTokens:10,cachedInputTokens:90,totalTokens:110,cacheAccounting:'included'});
  Object.assign(included.message.meta,{adapter:'codex'});
  const full = reply('already',4,{inputTokens:100,outputTokens:10,cachedInputTokens:90,totalTokens:200,cacheAccounting:'separate'});
  Object.assign(full.message.meta,{adapter:'agy'});
  const messages = [agy,explicit,included,full];
  seed(root,'p',messages);
  const {rows} = await scan(root);
  const expected = 2965813 + 200 + 110 + 200;
  const q = query();
  const summary = buildAnalyticsSummary(rows,[],q);
  expect(summary.totals).toMatchObject({totalTokens:expected,reportedTokens:223267});
  for (const list of [summary.buckets,summary.byModel,summary.bySession,summary.byAgent,summary.byHour]) {
    expect(list.reduce((n,x)=>n+x.totalTokens,0)).toBe(expected);
  }
  expect(buildAnalyticsHeatmap(rows,q).days.find(d=>d.day===q.today)?.totalTokens).toBe(expected);
  expect(buildAnalyticsLedger(rows,q).totals.totalTokens).toBe(expected);
  expect(formatAnalyticsCsv(rows,q)).toContain('"2965813","222847"');
  expect(summarizeTokenBreakdown(messages.map(r=>r.message)).totalTokens).toBe(expected);
  expect(agy.message.meta.usage).toMatchObject({totalTokens:222847});
  expect((await scan(root)).rows).toEqual(rows);
  // A version-1 cache can have valid file stamps but still carry the old raw counters.
  const file = join(root,'.stormic','sessions','.analytics','p.json');
  const old = JSON.parse(readFileSync(file,'utf8'));
  old.version = 1;
  old.rows[0].usage.totalTokens = 222847;
  writeFileSync(file,JSON.stringify(old));
  expect((await scan(root)).rows).toEqual(rows);
});

it('differences legacy AGY cache-inclusive snapshots by slot before period filters, across index reloads',async()=>{
  const root = fixture();
  const old = (seq:number,inputTokens:number,outputTokens:number,totalTokens:number,slot='primary',thread='')=>{
    const r=reply('old'+seq,seq,{inputTokens,outputTokens,totalTokens});
    Object.assign(r.message.meta,{sessionSlot:slot,diagnostics:{command:'agy',args:thread?['--conversation',thread]:[]}});
    return r;
  };
  const first = old(1,411637,8856,112431);
  first.message.timestamp-=86400000;
  seed(root,'p',[first,old(2,100,10,20,'observer')]);
  await scan(root);
  const resumed = old(3,650738,14106,240069,'primary','one');
  appendFileSync(journal(root,'p'),JSON.stringify(resumed)+'\n');
  const {rows} = await scan(root);
  const totals = buildAnalyticsSummary(rows,[],query('period=today')).totals;
  expect(totals).toMatchObject({totalTokens:110+664844-420493,reportedTokens:20+240069-112431,reconstructed:2});
  expect(rows[2]?.usage).toMatchObject({cachedInputTokens:424775-308062,totalTokens:664844-420493});
});

it('replays a synthetic 354-turn historical baseline without retaining private journals',async()=>{
  const root = fixture();
  const rows = Array.from({length:354},(_,i)=>reply(String(i),i+1,i>=335 ? null :
    {totalTokens:i===0?49703232:i===66?1207648834:0}));
  seed(root,'parent',rows);
  seed(root,'fork',rows.slice(0,66),66);
  expect(buildAnalyticsSummary((await scan(root)).rows,[],query()).totals)
    .toMatchObject({calls:354,totalTokens:1257352066,missing:19});
});

it('merges Claude snapshots once and prefers the final provider total',()=>{
  const state = createClaudeParseState();
  const usage = { input_tokens:2,cache_read_input_tokens:7,cache_creation_input_tokens:3,output_tokens:1 };
  const send = (event:unknown)=>parseClaudeNdjsonEvent(event,state);
  send({type:'stream_event',event:{type:'message_start',message:{id:'m',usage}}});
  send({type:'assistant',message:{id:'m',usage}});
  send({type:'stream_event',event:{type:'message_delta',usage:{output_tokens:4}}});
  expect(state.lastUsage).toMatchObject({quality:'partial',totalTokens:16,cachedInputTokens:7,cacheCreationTokens:3});
  expect(send({type:'result',subtype:'success',usage})).toMatchObject([{usage:{totalTokens:13}}]);
});

it('folds model aliases across analytics without changing recorded names or broadening API intersections',async()=>{
  const root=fixture();
  const records=['GPT-6.3-Astra','gpt-6.3-astra','GLM-5.4',''].map((model,i)=>{
    const r=reply(String(i),i+1,{totalTokens:i+1});
    r.message.meta.model=model;
    if(i===0) r.message.timestamp-=10*86400000;
    return r;
  });
  seed(root,'models',records);
  const {rows}=await scan(root);
  const recent=buildAnalyticsSummary(rows,[],query('model=GPT-6.3-Astra'));
  expect(recent.filters.models).toEqual(['GLM-5.4','gpt-6.3-astra','—']);
  expect(recent.byModel).toMatchObject([{model:'gpt-6.3-astra',calls:1,totalTokens:2}]);
  const q=query('model=%20GpT-6.3-Astra%20&period=all&split=model');
  const summary=buildAnalyticsSummary(rows,[],q);
  expect(summary.byModel).toMatchObject([{model:'gpt-6.3-astra',calls:2,totalTokens:3}]);
  const ledger=buildAnalyticsLedger(rows,q);
  expect(ledger.series).toMatchObject([{name:'gpt-6.3-astra'}]);
  expect(ledger.rows.map(r=>r.model)).toEqual(['gpt-6.3-astra','GPT-6.3-Astra']);
  expect(buildAnalyticsHeatmap(rows,q).days.reduce((n,d)=>n+d.totalTokens,0)).toBe(3);
  const csv=formatAnalyticsCsv(rows,q);
  expect(csv.split('\n')).toHaveLength(3);
  expect(csv).toContain('"GPT-6.3-Astra"');
  expect(csv).toContain('"gpt-6.3-astra"');
  expect(buildAnalyticsSummary(rows,[],query('model=—')).totals.calls).toBe(1);
  expect(buildAnalyticsSummary(rows,[],query('agentId=other&model=gpt-6.3-astra'))).toMatchObject({
    emptyReason:'filters',totals:{calls:0}
  });
  expect(buildAnalyticsSummary(rows,[],query('model=gpt-6.3-astra&period=custom&from=2026-10-01&to=2026-10-03')).emptyReason).toBe('period');
  expect(buildAnalyticsSummary([],[],q).emptyReason).toBe('history');
});

it('serves scoped GETs and rejects stale scopes and invalid filters',async()=>{
  const cwd=fixture();
  seed(cwd,'base',[reply('a',1)]);
  const web=await startWebServer({cwd,port:0,workspaceRegistryDir:fixture(),config:structuredClone(DEFAULT_CONFIG)});
  try {
    const get=(path:string)=>fetch(web.url+'/api/analytics/'+path);
    const s=await (await get('summary?period=all')).json();
    expect(s.totals).toMatchObject({calls:1,totalTokens:12});
    expect((await (await get('requests?period=all')).json()).totals).toEqual(s.totals);
    expect((await (await get('heatmap')).json()).days).toHaveLength(371);
    expect(await (await get('requests.csv?period=all')).text()).toContain('GLM-5.4');
    expect((await get('summary?view=stale')).status).toBe(409);
    expect((await get('summary?pageSize=9999')).status).toBe(400);
  } finally { await web.close(); }
});
it('isolates remote access and skips missing registered workspaces without creating runtimes',async()=>{
  const cwd=fixture(), other=fixture(), workspaceRegistryDir=fixture();
  const make = (isRemote:boolean)=>new WorkspaceHub({cwd,workspaceRegistryDir,isRemote,config:structuredClone(DEFAULT_CONFIG)});
  const all=(hub:WorkspaceHub)=>hub.analytics('ws-startup','summary',new URLSearchParams('scope=all&period=all'),new AbortController().signal);
  const hub=make(false);
  try {
    const preview=await hub.previewWorkspace(other,'test',false);
    await hub.registerWorkspace({view:'test',requestId:'reg-1',previewToken:preview.previewToken});
    seed(other,'other',[reply('a',1)]);
    expect(await all(hub)).toMatchObject({totals:{totalTokens:12}});
    expect(existsSync(join(other,'.stormic','sessions','.session-index.json'))).toBe(false);
    rmSync(other,{recursive:true,force:true});
    expect(await all(hub)).toMatchObject({skippedWorkspaces:1});
  } finally { await hub.dispose(); }
  const remote=make(true);
  try { await expect(all(remote)).rejects.toMatchObject({status:403}); } finally { await remote.dispose(); }
});
