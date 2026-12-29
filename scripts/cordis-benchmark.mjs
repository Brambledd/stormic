// Run in its own process so firstUseMs includes the cold Cordis import.
import assert from 'node:assert/strict';
import { comparisonFixture } from './cordis-fixture.ts';

process.env.STORMIC_CORDIS_COMPARISON = '1';
const app = await comparisonFixture();
const body = { sessionId: 'a', replyToSeq: 1, messageSeqs: [2, 3] };
const round = n => Number(n.toFixed(3));
function summary(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return { p50: round(sorted[99]), p95: round(sorted[189]), max: round(sorted.at(-1)) };
}
try {
  const baseline = await (await app.post('compare-replies', body)).json();
  assert.equal(baseline.comparison.key, '1:2,3');
  async function measure(comparisonMode) {
    const start = performance.now();
    const result = await (await app.post('compare-replies', { ...body, comparisonMode })).json();
    const elapsed = performance.now() - start;
    assert.deepEqual(result.comparison, baseline.comparison);
    if (comparisonMode === 'ab') {
      assert.deepEqual(result.presentation, { order: ['divergences','consensus'], badge: 2, sources: ['B@1','A@1'] });
    } else assert.deepEqual(result, baseline);
    return elapsed;
  }
  const firstUseMs = round(await measure('ab'));
  const rounds = [];
  for (let i = 0; i < 3; i++) {
    const off = [], on = [], delta = [];
    for (let pair = -20; pair < 200; pair++) {
      const first = await measure(pair % 2 ? 'ab' : 'off');
      const second = await measure(pair % 2 ? 'off' : 'ab');
      if (pair < 0) continue;
      off.push(pair % 2 ? second : first);
      on.push(pair % 2 ? first : second);
      delta.push(on[pair] - off[pair]);
    }
    rounds.push({ off: summary(off), on: summary(on), pairedDelta: summary(delta) });
  }
  assert.equal(app.calls.length, 1);
  console.log(JSON.stringify({ firstUseMs, modelCalls: app.calls.length, rounds }, null, 2));
  assert.ok(rounds.every(row => row.pairedDelta.p95 <= 10), 'p95 over 10 ms');
} finally {
  await app.close();
}
