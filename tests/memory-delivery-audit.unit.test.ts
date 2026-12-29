import { it, expect } from 'vitest';
import { deliveryFailures, deliveryCohorts } from '../scripts/memory-delivery-audit.mjs';

it('includes both independent cohorts in a strict delivery audit without opt-in flags', async () => {
  const cohorts = await deliveryCohorts(new Set(['--strict-delivery']));
  expect(cohorts.map(([name]) => name)).toEqual(['original','followup','validation','independent','recheck']);
});

const perf = {p50Ms:1, timeouts:0, noAdditions:0};
const good = {
  pairs: 160, plain: 160, structured: 160, isolated: 160, budgetChecks: 160, observations: 160,
  timing: { cold: { ...perf,n: 30, p95Ms: 25 }, warm: { ...perf,n: 200, p95Ms: 2 }, competing: { ...perf,n: 200, p95Ms: 50 } },
};
it('requires complete input comparisons, actual observations and measured overhead', () => {
  expect(deliveryFailures(good)).toEqual([]);
  for (const field of ['pairs', 'plain', 'structured', 'isolated', 'budgetChecks', 'observations']) {
    expect(deliveryFailures({...good, [field]:159})).not.toEqual([]);
  }
  for (const timing of [{}, {...good.timing, cold:{n:30,p95Ms:1}}, {...good.timing, cold:{...perf,n:29,p95Ms:0}}, {...good.timing, warm:{...perf,n:200,p95Ms:51}},
                        {...good.timing, competing:{n:200,p95Ms:NaN}}]) {
    expect(deliveryFailures({...good,timing})).not.toEqual([]);
  }
});
