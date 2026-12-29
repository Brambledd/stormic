import { expect, it } from 'vitest';
import * as store from '../src/core/memory-store.js';
import { runHoldout } from './association-holdout.mjs';
import { scoreQuestion, summarize, qualityFailures } from '../scripts/association-score.mjs';

type Ref = { id: string, revision: number };

it('scores D/L on both simulated routes without mixing the controls into P/N observations', () => {
  const rows: unknown[] = [];
  const probes = new Set<string>();
  const series = (count: number) => Array.from({ length: count }, (_, i) => i + 100);
  const cases = {
    direct: { codes: series(40).map(i => ['查 K' + i, 'K' + i + ' 使用附件']) },
    lifecycle: { access: series(40).map(i => [i < 103 ? 'deny' : '?local', 'X' + i + ' 带备件', '查 X' + i]) },
    positive: { cases: ['全量载入造成 OOM', '插件泄漏', ...series(80).map(i => '准备全量读取' + i)] },
    negative: { cases: ['插件泄漏', ...series(80).map(i => '排版' + i)] },
  };
  const report = runHoldout(store, () => [], cases, {
    group: 'followup',
    select({ id, cwd, hits, shadow, root }: { id: string, cwd: string, hits: Ref[], shadow: Ref[], root: string }) {
      expect(root).toBe('primary');
      expect(shadow).toEqual([]);
      probes.add(id);
      if (id === 'D01' || id === 'L04') return {
        direct: hits, selected: hits.map(hit => ({ ...hit, revision: hit.revision - 1 })),
      };
      if (id === 'D02') return { selected: hits };
      if (id === 'D03') return { direct: hits, selected: [...hits, ...hits] };
      if (id === 'D04') return undefined;
      if (id === 'L01') return { direct: hits, selected: [wrong] };
      if (id === 'L02') return { direct: [wrong], selected: hits };
      if (id === 'L03') return { direct: [], selected: [], timedOut: true };
      if (/^[DL]/.test(id)) return { direct: hits, selected: hits };
      const selected = store.readMemories(cwd).list(root).filter(entry => entry.content === '全量载入造成 OOM');
      return { selected, direct: hits };
    },
    observe(row: unknown) { rows.push(row); },
  });
  expect(rows).toHaveLength(160);
  expect(rows[0]).toMatchObject({ group: 'followup', id: 'P01', selected: { hit: true, nonTarget: false } });
  expect(rows.at(-1)).toMatchObject({ id: 'N80', selected: { count: 0 } });
  expect(report.positive.shadowTop2).toBe(0);
  expect(report.positive.union).toBe(report.positive.direct);
  expect(report.total).toBe(240);
  expect(report.groups.D01).toEqual({ total: 40, passed: 40 });
  expect(report.groups.L01).toEqual({ total: 40, passed: 40 });
  expect(report).not.toHaveProperty('rows');
  expect(probes.size).toBe(240);
  expect(report.controls).toEqual({
    direct: { total: 40, direct: 38, selected: 37, timeouts: 0 },
    lifecycle: { total: 40, direct: 38, selected: 37, timeouts: 1 },
  });
  expect(report.failed.controls.map(({ id }: { id: string }) => id)).toEqual(
    ['D01', 'D02', 'D03', 'D04', 'L01', 'L02', 'L03', 'L04']);
  expect(report.failed.controls[6]).toMatchObject({ id: 'L03', timedOut: true, direct: false, selected: false });
  expect(JSON.stringify(report.failed.controls)).not.toContain('private');
}, 20_000);

const target = { id: 'private-target', revision: 2 };
const wrong = { id: 'private-other', revision: 1, line: '/private/path' };
const old = { ...target, revision: 1 };
function question(id: string, hits: Ref[], shadow: Ref[], group = 'original') {
  return scoreQuestion({ group, id, target: id.startsWith('P') ? target : undefined, hits, shadow,
    simulation: { direct: hits, selected: [...hits, ...shadow] }, elapsedMs: 1 });
}

it('scores the top two, deduplicates across routes, and never logs an entry or free-form reason', () => {
  const row = scoreQuestion({ group: 'original', id: 'P01', target, hits: [wrong],
    shadow: [wrong, old, target], elapsedMs: 1.25, simulation: {
      direct: [], selected: [target, target], reasons: ['budget', wrong.line], budgetDropped: 1,
    } });
  expect(row.shadowTop2.hit).toBe(false);
  expect(row.union).toEqual({ hit: false, nonTarget: true, count: 2 });
  expect(row.selected).toEqual({ hit: true, nonTarget: false, count: 1 });
  expect(row).toMatchObject({ reasons: ['budget'], budgetDropped: 1, timedOut: false, elapsedMs: 1.25 });
  expect(JSON.stringify(row)).not.toContain('private');
});

it('separates interference from only-wrong versions, empty results and overlapping false positives', () => {
  const rows = [
    question('P01', [target], [target]), question('P02', [target], [old]),
    question('P03', [], [old]), question('P04', [wrong], []), question('P05', [], []),
    question('N01', [wrong], [wrong]), question('N02', [], [wrong]), question('N03', [wrong], []),
  ];
  const { raw, simulation } = summarize(rows);
  const positive = { hit: 2, clean: 1, withInterference: 1, onlyWrong: 2, missed: 3 };
  expect(raw.positive).toMatchObject(positive);
  expect(simulation.positive).toMatchObject(positive);
  expect(raw.negative).toMatchObject({ directOnly: 1, shadowOnly: 1, both: 1, unionNonempty: 3 });
  expect(simulation.negative).toMatchObject({ directNonempty: 2, unionNonempty: 3 });
});

it('counts a timeout as a miss even when a provisional target exists', () => {
  const timed = scoreQuestion({ group: 'original', id: 'P01', target, hits: [target], shadow: [],
    simulation: { direct: [target], selected: [target], timedOut: true }, elapsedMs: 51 });
  expect(timed.timedOut).toBe(true);
  expect(timed.union.hit).toBe(true);
  expect(summarize([timed]).simulation.positive.missed).toBe(1);
});

const report = {
  total: 240, direct: { total: 40, correct: 40 }, lifecycle: { total: 40, passed: 40 },
  positive: { total: 80 }, negative: { total: 80 },
  controls: {
    direct: { total: 40, direct: 40, selected: 40, timeouts: 0 },
    lifecycle: { total: 40, direct: 40, selected: 40, timeouts: 0 },
  },
};
function cohort(group = 'original', successes = 80, ordinary = 0, associated = 0) {
  const rows = [];
  for (let index = 1; index <= 80; index++) {
    const suffix = String(index).padStart(2, '0');
    rows.push(question('P' + suffix, [], index <= successes ? [target] : [], group));
    rows.push(question('N' + suffix, index <= ordinary ? [wrong] : [],
      index > 80 - associated ? [wrong] : [], group));
  }
  return rows;
}

it('rejects three association and nine disjoint direct errors even if association alone passes', () => {
  const rows = cohort('original', 80, 9, 3);
  const errors = qualityFailures('original', report, rows);
  expect(errors.join(' ')).toContain('directNonempty');
  expect(errors.join(' ')).toContain('unionNonempty');
  expect(errors.join(' ')).not.toContain('falseShadow');
  expect(summarize(rows).simulation.negative.unionNonempty).toBe(12);
});

it('requires all 160 distinct observations with both simulated routes, plus perfect D/L', () => {
  const rows = cohort();
  expect(qualityFailures('original', report, rows)).toEqual([]);
  for (const bad of [rows.slice(1), [rows[1], ...rows.slice(1)],
    [{ ...rows[0], selected: null }, ...rows.slice(1)], [{ ...rows[0], filteredDirect: null }, ...rows.slice(1)]]) {
    expect(qualityFailures('original', report, bad)).not.toEqual([]);
  }
  expect(qualityFailures('original', { ...report, lifecycle: { total: 40, passed: 39 } }, rows)).not.toEqual([]);
  expect(qualityFailures('original', { ...report, direct: { total: 40, correct: 39 } }, rows)).not.toEqual([]);
  const baseline = scoreQuestion({ group: 'original', id: 'P01', target, hits: [target], shadow: [] });
  expect(baseline.selected).toBeNull();
  expect(summarize([baseline]).simulation).toBeNull();
});

it.each(['direct', 'lifecycle'] as const)('requires complete simulated %s checks even with a perfect baseline', key => {
  const rows = cohort();
  expect(qualityFailures('original', { ...report, controls: undefined }, rows)).not.toEqual([]);
  for (const change of [{ total: 39 }, { direct: 39 }, { selected: 39 }, { timeouts: 1 }, { timeouts: undefined }]) {
    const controls = { ...report.controls, [key]: { ...report.controls[key], ...change } };
    expect(qualityFailures('original', { ...report, controls }, rows).join(' ')).toContain('controls.' + key);
  }
});

it.each(['group', 'id', 'reasons', 'elapsedMs', 'timedOut', 'budgetDropped'])(
  'does not accept a report missing the per-question field %s', field => {
    const rows = cohort();
    delete rows[0][field];
    expect(qualityFailures('original', report, rows)).not.toEqual([]);
  });

it.each([['original', 80], ['followup', 79], ['validation', 79], ['independent', 76], ['recheck', 76]] as const)(
  'applies the specific minimum to %s', (group, threshold) => {
    expect(qualityFailures(group, report, cohort(group, threshold, 2, 2))).toEqual([]);
    expect(qualityFailures(group, report, cohort(group, threshold - 1))).not.toEqual([]);
  });

it('checks raw association and clean targets independently of the merged count', () => {
  const rows = cohort();
  for (let index = 0; index < 10; index++) {
    rows[index * 2] = question(rows[index * 2].id, [target, wrong], []);
    rows[index * 2 + 1] = question(rows[index * 2 + 1].id, [], [wrong]);
  }
  const errors = qualityFailures('original', report, rows).join(' ');
  for (const metric of ['clean', 'shadowTop2', 'falseShadow']) expect(errors).toContain(metric);
});
