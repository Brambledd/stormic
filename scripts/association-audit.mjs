// node --import tsx scripts/association-audit.mjs [--baseline] [--followup] [--validation] [--details] [--strict] [--independent] [--recheck]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as store from '../src/core/memory-store.ts';
import { runHoldout } from '../tests/association-holdout.mjs';
import { qualityFailures, summarize } from './association-score.mjs';

const flags = new Set(process.argv.slice(2));
const strict = flags.has('--strict');
const cohorts = [['original', undefined, '']];
if (strict || flags.has('--followup')) cohorts.push(['followup', await import('../tests/association-followup.mjs'),
  ' (follow-up P/N, shared D/L)']);
if (strict || flags.has('--validation')) cohorts.push(['validation', await import('../tests/association-validation.mjs'),
  ' (validation P/N, shared D/L)']);
if (flags.has('--independent')) cohorts.push(['independent', await import('../tests/association-independent.mjs'),
  ' (independent)']);
if (flags.has('--recheck')) cohorts.push(['recheck', await import('../tests/association-recheck.mjs'), ' (recheck)']);
for (const [group, cases] of cohorts) {
  if (group === 'original') continue;
  const required = ['independent','recheck'].includes(group) ? ['positive', 'negative', 'direct', 'lifecycle'] : ['positive', 'negative'];
  if (required.some(key => !cases[key])) throw Error('Incomplete holdout: ' + group);
}

function report(label, source, implementation, shadow, [group, cases, suffix]) {
  const candidate = implementation === store && shadow;
  const rows = [];
  const result = runHoldout(implementation, shadow ?
    (cwd, root, query, canRead) => implementation.readMemories(cwd).associations(root, query, canRead)
    : () => [], cases, {
      group, observe: row => rows.push(row),
      select: candidate && implementation.simulateRecall
        ? ({ cwd, root, query, canRead }) => implementation.simulateRecall(cwd, root, query, canRead)
        : undefined,
    });
  const { failed, groups, ...totals } = result;
  const failures = candidate && strict ? qualityFailures(group, result, rows) : undefined;
  console.log(JSON.stringify({ label: label + suffix, source, group, ...totals, ...summarize(rows),
    qualityFailures: failures, ...(flags.has('--details') ? { failed, groups, rows } : {}) }));
  if (!candidate) return;
  const legacyFailure = result.direct.correct < 38 || result.positive.shadowTop2 < 68 ||
    result.negative.falseShadow > 4 || result.lifecycle.passed !== 40;
  if (strict ? failures.length : legacyFailure) process.exitCode = 1;
}

// Load the store and its runtime dependencies from the same commit without switching checkout.
async function baseline(commit, modules, replay) {
  const cwd = mkdtempSync(join(tmpdir(), 'stormic-baseline-'));
  try {
    writeFileSync(join(cwd, 'package.json'), '{"type":"module"}');
    for (const name of modules) {
      const source = execFileSync('git', ['show', commit + ':src/core/' + name + '.ts'],
        { cwd: new URL('../', import.meta.url) });
      writeFileSync(join(cwd, name + '.ts'), source);
    }
    replay(await import(pathToFileURL(join(cwd, 'memory-store.ts')).href));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
const originalModules = ['brand', 'decision-candidate', 'decision-policy', 'memory-store'];
if (flags.has('--baseline')) {
  await baseline('b6ac872', originalModules, old => report('A1.5', 'b6ac872', old, false, cohorts[0]));
}
report('PR1', 'working-tree', store, false, cohorts[0]);
for (const cohort of cohorts) report('PR1+PR2', 'working-tree', store, true, cohort);
if (flags.has('--baseline')) {
  const commit = 'd822dcb50e1c14954b7b63d1b0e15e6f67ecc77f';
  await baseline(commit, [...originalModules, 'memory-query', 'memory-association'], old => {
    for (const cohort of cohorts) {
      if (!['independent','recheck'].includes(cohort[0])) report('d822dcb', commit, old, true, cohort);
    }
  });
}
