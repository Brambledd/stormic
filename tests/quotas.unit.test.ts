import { expect, test, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeAccounts, codexRecord, claudeRecord, quotas } from '../src/web/quotas.js';

test('standalone Codex can read a previous day when today has no usage yet', async () => {
  const root = await mkdtemp(join(tmpdir(),'stormic-quotas-'));
  try {
    vi.stubEnv('CODEX_HOME',root);
    vi.stubEnv('CLAUDE_CONFIG_DIR',root);
    vi.stubEnv('ALMA_API_URL','http://127.0.0.1:1');
    for (const offset of [0,1]) {
      const date = new Date();
      date.setDate(date.getDate()-offset);
      const dir = join(root,'sessions',String(date.getFullYear()),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0'));
      await mkdir(dir,{recursive:true});
      const record = JSON.stringify({timestamp:date.toISOString(),type:'event_msg',payload:{type:'token_count',
        rate_limits:{secondary:{window_minutes:10080,used_percent:30,resets_at:Math.floor(Date.now()/1000)+86400}}}});
      await writeFile(join(dir,'rollout-test.jsonl'),'{"payload":{"model_provider":"openai"}}\n'+(offset ? record : ''));
    }
    expect(await quotas(true)).toMatchObject({source:'CLI',accounts:[{name:'Codex',windows:[{remaining:70}]}]});
  } finally {
    vi.unstubAllEnvs();
    await rm(root,{recursive:true,force:true});
  }
});

test('preserves account separation and groups without forwarding raw identity or unknown fields', () => {
  const a = {name:'Agy', account:'private@example.org', secret:'private', windows:[
    {name:'Weekly', group:'Pro', used:82.5}, {name:'5 hours', used:0}, {name:'unknown', used:null},
    {name:'extra', unlimited:true}, {name:'other', text:'Unavailable'}
  ]};
  const rows = normalizeAccounts([a, a, null]);
  expect(rows).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toContain('private');
  expect(rows[0].windows.map(w => w.remaining)).toEqual([17.5,100,null,null,null]);
  expect(rows[0].windows[0].group).toBe('Pro');
});
test('Codex ignores model-only limits and expired records', () => {
  const event = (limit_id:string, resets_at:number) => JSON.stringify({timestamp:new Date().toISOString(),
    type:'event_msg',payload:{type:'token_count',rate_limits:{limit_id,primary:{used_percent:91,window_minutes:300,resets_at}}}});
  const future = Math.floor(Date.now()/1000)+600;
  expect(codexRecord(event('spark',future))).toBeUndefined();
  expect(codexRecord(event('codex',1))).toBeUndefined();
  expect(codexRecord(event('codex',future))?.windows[0]).toMatchObject({name:'5 hours',remaining:9});
});
test('Claude reads the cached window and skips missing utilization', () => {
  expect(claudeRecord({cachedUsageUtilization:{fetchedAtMs:Date.now(),utilization:{
    five_hour:{utilization:100}, seven_day:null
  }}})?.windows.map(w=>w.remaining)).toEqual([0]);
});
