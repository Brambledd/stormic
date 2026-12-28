// node --import tsx scripts/association-audit.mjs [--baseline] [--followup] [--validation] [--details]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as store from '../src/core/memory-store.ts';
import { runHoldout } from '../tests/association-holdout.mjs';

function report(label, implementation, shadow, followup) {
  const result = runHoldout(implementation, shadow ?
    (cwd, root, query, canRead) => implementation.readMemories(cwd).associations(root, query, canRead)
    : () => [], followup);
  const { failed, groups, ...totals } = result;
  console.log(JSON.stringify({ label, ...totals, ...(process.argv.includes('--details') ? { failed, groups } : {}) }));
  if (shadow && (result.direct.correct < 38 || result.positive.shadowTop2 < 68 ||
      result.negative.falseShadow > 4 || result.lifecycle.passed !== 40)) process.exitCode = 1;
}

// Replay only the original store and its local runtime imports. Never switch the checkout.
if (process.argv.includes('--baseline')) {
  const cwd = mkdtempSync(join(tmpdir(), 'stormic-a15-'));
  try {
    writeFileSync(join(cwd,'package.json'), '{"type":"module"}');
    for (const name of ['brand', 'decision-candidate', 'decision-policy', 'memory-store']) {
      const source = execFileSync('git', ['show', 'b6ac872:src/core/' + name + '.ts']);
      writeFileSync(join(cwd, name + '.ts'), source);
    }
    report('A1.5', await import(pathToFileURL(join(cwd,'memory-store.ts')).href), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
report('PR1', store, false);
report('PR1+PR2', store, true);
if (process.argv.includes('--followup')) {
  report('PR1+PR2 (follow-up P/N, shared D/L)', store, true, await import('../tests/association-followup.mjs'));
}
if (process.argv.includes('--validation')) {
  report('PR1+PR2 (validation P/N, shared D/L)', store, true, await import('../tests/association-validation.mjs'));
}
