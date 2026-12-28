import { expect, it } from 'vitest';

async function query(input: Record<string, unknown>) {
  const { buildGoalMemoryQuery } = await import('../src/core/memory-query.js');
  return buildGoalMemoryQuery(input);
}

it('ignores absent fields and model generated context', async () => {
  expect(await query({ title:'  ', goalStateBlock:'旧黑板', summary:'旧摘要', instruction:'旧指令', memory:'旧经验' })).toBe('');
});
it('deduplicates and limits trusted fields independently', async () => {
  const title = '甲'.repeat(241);
  const goal = '乙'.repeat(1301);
  const file = 'src/' + 'a'.repeat(280);
  expect(await query({ title, goal, files:[file] })).toBe([title.slice(0,240),goal.slice(0,1300),file.slice(0,260)].join('\n'));
  expect(await query({ title:' 订单 ', goal:'订单', files:['x.ts','x.ts'] })).toBe('订单\nx.ts');
});
it('uses only a current unresolved verifier category on replanning', async () => {
  const failure = { category:'lock_contention', source:'verifier', current:true, resolved:false };
  const base = { title:'订单', replan:true, failure };
  expect(await query(base)).toBe('lock_contention\n订单');
  expect(await query({ ...base, replan:false })).toBe('订单');
  for (const patch of [{ resolved:true }, { current:false }, { category:'fabricated' }, { source:'model' }]) {
    expect(await query({ ...base, failure:{ ...failure,...patch } })).toBe('订单');
  }
});
