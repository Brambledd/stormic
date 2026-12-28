// Run with node --import tsx scripts/decision-condition-audit.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeMemory, readMemories } from '../src/core/memory-store.ts';
import { DEFAULT_CONFIG } from '../src/core/config.ts';
import { BrainstormRoom } from '../src/core/room.ts';
import { SessionStore } from '../src/core/store.ts';

const cwd = mkdtempSync(join(tmpdir(), 'decision-check-'));
try {
  const put = data => changeMemory(cwd, 'primary', {type:'decision', ...data});
  put({action:'create', requestId:'create-blue', content:'订单导入 BLUE_ONLY'});
  put({action:'propose', requestId:'propose-green', content:'订单导入 GREEN_ONLY'});
  const items = readMemories(cwd).list('primary');
  const old = items.find(x => x.status === 'active');
  const draft = items.find(x => x.status === 'candidate');
  put({action:'resolveDecision', requestId:'coexist-routes', resolution:'coexist',
    decisionKey:old.decisionKey, id:draft.id, revision:draft.revision,
    targetId:old.id, targetRevision:old.revision,
    appliesWhen:{dimension:'环境',value:'生产'}, targetAppliesWhen:{dimension:'环境',value:'测试'}});
  const actual = {};
  for (const env of ['生产','测试','未知']) {
    const calls = [];
    const agent = {id:'one',name:'one',adapter:'openai-api',aliases:['@one'],role:'review',enabled:true};
    const adapter = {kind:agent.adapter,capabilities:{supportsReadOnly:true,supportsNativeResume:false},
      async checkAvailable(){return {ok:true}},
      async *invoke(req){calls.push(req);yield {type:'text_delta',text:'ok'};yield {type:'done'}}};
    const room = new BrainstormRoom({cwd,store:new SessionStore(cwd),config:{...DEFAULT_CONFIG,agents:[agent]},
      adapters:new Map([[agent.adapter,adapter]])});
    await room.sendUserMessage('@one 订单导入，环境='+env+'，走哪条线？');
    assert.equal(calls.length,1);
    actual[env] = [calls[0].prompt,JSON.stringify(calls[0].structuredPrompt)].map(
      text => ['BLUE_ONLY','GREEN_ONLY'].filter(marker => text.includes(marker)));
  }
  console.log(JSON.stringify(actual));
  assert.deepEqual(actual,{'生产':[['GREEN_ONLY'],['GREEN_ONLY']],'测试':[['BLUE_ONLY'],['BLUE_ONLY']],'未知':[[],[]]});
} finally { rmSync(cwd,{recursive:true,force:true}); }
