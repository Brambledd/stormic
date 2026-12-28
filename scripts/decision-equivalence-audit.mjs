// Run with node --import tsx scripts/decision-equivalence-audit.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeMemory, readMemories, recallMemories } from '../src/core/memory-store.ts';

const conflicts = [];
for (const [a,b] of [['生产','prod'],['prod','production'],['测试','test'],['测试环境','testing']]) {
  const cwd = mkdtempSync(join(tmpdir(),'decision-equivalence-'));
  try {
    const put = input => changeMemory(cwd,'primary',{type:'decision', ...input});
    put({action:'create',requestId:'create-blue',content:'订单导入走蓝线'});
    put({action:'propose',requestId:'propose-green',content:'订单导入走绿线'});
    const list = () => readMemories(cwd).list('primary');
    const target = list().find(x => x.status === 'active');
    const draft = list().find(x => x.status === 'candidate');
    try {
      put({action:'resolveDecision',resolution:'coexist',requestId:'resolve-routes',
        targetId:target.id,targetRevision:target.revision,decisionKey:target.decisionKey,
        id:draft.id,revision:draft.revision,
        targetAppliesWhen:{dimension:'环境',value:a},appliesWhen:{dimension:'环境',value:b}});
    } catch (e) {
      assert.match(e.message,/条件|重叠|共存/);
      assert.deepEqual(list().map(x=>x.status).sort(),['active','candidate']);
      continue;
    }
    const hits = recallMemories(cwd,'primary','订单导入 环境='+a);
    conflicts.push([a,b,hits.length]);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
}
console.log(JSON.stringify(conflicts));
assert.deepEqual(conflicts, [], 'Equivalent conditions must not be admitted as disjoint');