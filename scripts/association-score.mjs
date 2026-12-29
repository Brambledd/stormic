const reasons = new Set(['intent', 'evidence', 'ambiguous', 'budget', 'timeout', 'source', 'condition', 'no_match']);
const minimum = new Map([['original', 80], ['followup', 79], ['validation', 79], ['independent', 76], ['recheck', 76]]);

// Only counts and booleans leave the offline fixture. Never copy a hit into the report.
function score(hits, target, timedOut = false) {
  if (!Array.isArray(hits)) return null;
  const matches = hit => target && hit.id === target.id && hit.revision === target.revision;
  const count = new Set(hits.map(hit => JSON.stringify([hit.id, hit.revision]))).size;
  return { count, hit: !timedOut && hits.some(matches), nonTarget: hits.some(hit => !matches(hit)) };
}

export function scoreQuestion({ group, id, target, hits, shadow, simulation, elapsedMs }) {
  const top2 = shadow.slice(0, 2);
  const timedOut = simulation?.timedOut === true;
  return {
    group, id, direct: score(hits, target), shadowTop2: score(top2, target),
    union: score([...hits, ...top2], target),
    filteredDirect: score(simulation?.direct, target, timedOut),
    selected: score(simulation?.selected, target, timedOut),
    reasons: simulation?.reasons?.filter(reason => reasons.has(reason)) ?? [],
    budgetDropped: Number.isInteger(simulation?.budgetDropped) ? simulation.budgetDropped : 0,
    timedOut, elapsedMs,
  };
}

export function summarize(rows) {
  const p = rows.filter(row => row.id.startsWith('P'));
  const n = rows.filter(row => row.id.startsWith('N'));
  function positives(route) {
    const hit = p.filter(row => row[route].hit).length;
    const clean = p.filter(row => row[route].hit && !row[route].nonTarget).length;
    const onlyWrong = p.filter(row => !row[route].hit && row[route].nonTarget).length;
    return { hit, clean, withInterference: hit - clean, onlyWrong, missed: p.length - hit };
  }
  const raw = {
    positive: { ...positives('union'), shadowTop2: p.filter(row => row.shadowTop2.hit).length },
    negative: {
      directOnly: n.filter(row => row.direct.count && !row.shadowTop2.count).length,
      shadowOnly: n.filter(row => !row.direct.count && row.shadowTop2.count).length,
      both: n.filter(row => row.direct.count && row.shadowTop2.count).length,
      falseShadow: n.filter(row => row.shadowTop2.count).length,
      unionNonempty: n.filter(row => row.union.count).length,
    },
  };
  // Missing simulation is distinct from a simulated abstention (a scored empty selection).
  if (!rows.length || rows.some(row => !row.selected || !row.filteredDirect)) return { raw, simulation: null };
  const simulation = {
    positive: positives('selected'),
    negative: {
      directNonempty: n.filter(row => row.filteredDirect.count).length,
      unionNonempty: n.filter(row => row.selected.count).length,
    },
    timeouts: rows.filter(row => row.timedOut).length,
    budgetDropped: rows.reduce((sum, row) => sum + row.budgetDropped, 0),
  };
  return { raw, simulation };
}

export function qualityFailures(group, report, rows) {
  const failures = [];
  if (!minimum.has(group)) return ['unknown group'];
  if (report?.total !== 240 || report.positive?.total !== 80 || report.negative?.total !== 80)
    failures.push('incomplete holdout');
  if (report?.direct?.total !== 40 || report.direct.correct !== 40) failures.push('direct: expected 40/40');
  if (report?.lifecycle?.total !== 40 || report.lifecycle.passed !== 40) failures.push('lifecycle: expected 40/40');
  for (const key of ['direct', 'lifecycle']) {
    const control = report?.controls?.[key];
    if (control?.total !== 40 || control.direct !== 40 || control.selected !== 40 || control.timeouts !== 0)
      failures.push('controls.' + key + ': expected 40/40 on both simulated routes without timeout');
  }
  const valid = route => Number.isInteger(route?.count) && route.count >= 0 &&
    typeof route.hit === 'boolean' && typeof route.nonTarget === 'boolean';
  if (rows?.length !== 160 || rows.some(row => row?.group !== group || !/^[PN](0[1-9]|[1-7]\d|80)$/.test(row.id) ||
      ![row.direct, row.shadowTop2, row.union, row.selected, row.filteredDirect].every(valid) ||
      !Array.isArray(row.reasons) || typeof row.timedOut !== 'boolean' ||
      !Number.isInteger(row.budgetDropped) || row.budgetDropped < 0 ||
      !Number.isFinite(row.elapsedMs) || row.elapsedMs < 0) || new Set(rows.map(row => row.id)).size !== 160) {
    return [...failures, 'missing or invalid P/N observation or simulation'];
  }
  const { raw, simulation } = summarize(rows);
  const check = (name, value, limit, lower = false) => {
    if (lower ? value < limit : value > limit) failures.push(`${name}=${value}, expected ${lower ? '>=' : '<='}${limit}`);
  };
  check('shadowTop2', raw.positive.shadowTop2, 72, true);
  check('falseShadow', raw.negative.falseShadow, 4);
  check('simulation.directNonempty', simulation.negative.directNonempty, 4);
  check('simulation.hit', simulation.positive.hit, minimum.get(group), true);
  check('simulation.clean', simulation.positive.clean, 76, true);
  check('simulation.unionNonempty', simulation.negative.unionNonempty, 4);
  return failures;
}
