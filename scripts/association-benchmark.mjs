// node --import tsx scripts/association-benchmark.mjs
import { MemoryState } from '../src/core/memory-store.js';
import { strict as assert } from 'node:assert';
import { performance } from 'node:perf_hooks';

const state = new MemoryState();
const start = performance.now();
for (let i = 0; i < 10000; i++) {
  const id = 'row-' + i;
  const content = i % 10 ? '订单分批导入完成 ' + i : '订单全量读入造成内存超限 ' + i;
  state.apply({ request:id, signature:id, entries:[{
    id, root:'primary', revision:1, type:'lesson', content, reason:'', topics:[], files:[],
    status:'active', pinned:false, updatedAt:i,
  }] });
}
const replayMs = performance.now() - start;
const lookup = () => state.associations('primary', '能一次把所有图片读进来吗', () => true);
const timed = () => {
  const start = performance.now();
  const rows = lookup();
  const elapsed = performance.now() - start;
  assert.equal(rows.length, 2);
  return elapsed;
};
const cold = performance.now();
let passes = 1;
while (!lookup().length) assert.ok(++passes <= 100, 'backfill did not converge');
const backfillMs = performance.now() - cold;
for (let i=0; i<100; i++) timed();
const samples = Array.from({length:1000}, timed).sort((a,b)=>a-b);
console.log(JSON.stringify({entries:10000, samples:samples.length, replayMs, backfillMs, passes, p95Ms:samples[949]}));
assert.ok(samples[949] <= 50);
