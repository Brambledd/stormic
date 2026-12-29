// Offline synthetic replay. No model, private journal or project configuration is read.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { assembleTurnPrompts } from '../src/core/context.ts';
import * as store from '../src/core/memory-store.ts';
import { runHoldout } from '../tests/association-holdout.mjs';
import { qualityFailures, summarize } from './association-score.mjs';

const agent = { id:'probe', name:'probe', role:'review', adapter:'openai-api', enabled:true, aliases:['@probe'] };
const sampleSizes = { cold:30, warm:200, competing:200 };
const required = ['pairs','plain','structured','isolated','budgetChecks','observations'];

export function deliveryFailures(report) {
  const failures = [];
  for (const key of required) if (report[key] !== 160) failures.push(key);
  for (const [name, minimum] of Object.entries(sampleSizes)) {
    const timing = report.timing?.[name];
    if (!Number.isInteger(timing?.n) || timing.n < minimum ||
        !Number.isFinite(timing.p50Ms) || !Number.isFinite(timing.p95Ms) || timing.p95Ms > 50 ||
        ![timing.timeouts, timing.noAdditions].every(value => Number.isInteger(value) && value >= 0 && value <= timing.n)) failures.push(name);
  }
  return failures;
}

function assemble(query, memoryHits, optionalChars) {
  return assembleTurnPrompts({
    agent, allAgents:[agent], lastSeenSeq:0, sessionState:'fresh', hasNativeSession:false,
    messages:[{ id:'fixture', seq:1, timestamp:1, senderId:'user', senderName:'User', role:'user', content:query }],
    permissionMode:'read-only', scenario:'free-pass', budgetChars:16000,
    includeStructured:true, optionalChars, memoryHits,
  });
}

function turn(cwd, root, query, canRead, observe) {
  const stats = {unavailable:0, oversized:0};
  const hits = store.recallMemories(cwd, root, query, stats, canRead, observe);
  const {prompt, structuredPrompt, summary} = assemble(query, hits);
  return {prompt, structuredPrompt, hits:summary.memoryHits, stats};
}

function compare({cwd, root, query, canRead, id}, report) {
  const simulation = store.simulateRecall(cwd, root, query, canRead);
  const proposed = assemble(query, simulation.selected);
  if (!/^[PN]/.test(id)) return {...simulation, selected:proposed.summary.memoryHits ?? []};

  report.pairs++;
  const off = turn(cwd, root, query, canRead);
  const shadow = turn(cwd, root, query, canRead, added => { report.observations++; report.added += added; });
  if (isDeepStrictEqual(off, shadow)) report.isolated++;

  const lines = simulation.selected.map(hit => hit.line);
  if (proposed.prompt && lines.every(line => proposed.prompt.includes(line))) report.plain++;
  const structured = proposed.structuredPrompt?.messages.map(m => m.content).join('\n');
  if (structured && lines.every(line => structured.includes(line))) report.structured++;
  const tight = assemble(query, simulation.selected, 0);
  const expected = simulation.selected.filter(h => h.pinned);
  if (isDeepStrictEqual((tight.summary.memoryHits ?? []).map(h => h.id), expected.map(h => h.id)) &&
      simulation.selected.filter(h => !h.pinned).every(h =>
        !tight.prompt.includes(h.line) && tight.structuredPrompt.messages.every(m => !m.content.includes(h.line)))) {
    report.budgetChecks++;
  }
  return {...simulation, selected:proposed.summary.memoryHits ?? []};
}

// Synthetic journals exercise cold replay and real file-backed evidence checks.
// Each cold pair uses two fresh directories to avoid warming the second run.
function fixture(dir, count) {
  const log = store.memoryLog(dir);
  const sessions = join(dirname(dirname(log)), 'sessions');
  mkdirSync(dirname(log), {recursive:true});
  mkdirSync(sessions, {recursive:true});
  const rows = [];
  const tasks = ['地图拼接','文件压缩','图层渲染','照片归档','发票整理','音频去重','图集配准','报表核对'];
  for (let i=0; i<count; i++) {
    const id = 'case-'+i;
    const content = tasks[i]+'全量读入导致 OOM';
    const msg = {id, seq:i+1, role:'user', senderId:'user', senderName:'User', timestamp:1, content};
    const line = JSON.stringify({type:'message', message:msg});
    writeFileSync(join(sessions,id+'.jsonl'),line+'\n');
    const source = {...store.evidence(id,msg),offset:0,length:Buffer.byteLength(line)};
    rows.push(JSON.stringify({request:id,signature:id,entries:[{
      id,root:'primary',status:'active',type:'lesson',content,source,reason:'',
      revision:1,topics:[],files:[],updatedAt:i,pinned:false,
    }]}));
  }
  writeFileSync(log,rows.join('\n')+'\n');
  return dir;
}

function measure(base, name) {
  const query = '要把所有航拍影像一次读进内存拼接吗';
  const n = sampleSizes[name];
  const count = name === 'competing' ? 8 : 1;
  const hot = name === 'cold' ? null : fixture(join(base,name),count);
  const samples = [];
  let observations = 0, timeouts = 0, noAdditions = 0;
  const observed = (added, timeout) => {
    observations++;
    if (timeout) timeouts++;
    if (!added) noAdditions++;
  };
  const allow = () => true;
  if (hot) turn(hot, 'primary', query, allow, () => {});
  for (let i=0; i<n; i++) {
    const paths = hot ? [hot,hot] : [0,1].map(k => fixture(join(base,name+i+'-'+k),count));
    const durations = [];
    for (const k of (i%2 ? [1,0] : [0,1])) {
      const start = performance.now();
      turn(paths[k], 'primary', query, allow, k ? observed : undefined);
      durations[k] = performance.now()-start;
    }
    samples.push(durations[1]-durations[0]);
  }
  if (observations !== n) throw Error('Incomplete observation timing');
  samples.sort((a,b)=>a-b);
  const percentile = value => samples[Math.ceil(n*value)-1];
  return {n, count, p50Ms:percentile(0.5), p95Ms:percentile(0.95), p99Ms:percentile(0.99),
    timeouts, timeoutRate:timeouts/n, noAdditions};
}

export async function deliveryCohorts(flags) {
  const strict = flags.has('--strict-delivery');
  const cohorts = [
    ['original', undefined],
    ['followup', await import('../tests/association-followup.mjs')],
    ['validation', await import('../tests/association-validation.mjs')],
  ];
  if (strict || flags.has('--independent')) cohorts.push(['independent', await import('../tests/association-independent.mjs')]);
  if (strict || flags.has('--recheck')) cohorts.push(['recheck', await import('../tests/association-recheck.mjs')]);
  return cohorts;
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  const cohorts = await deliveryCohorts(flags);
  const temp = mkdtempSync(join(tmpdir(), 'memory-timing-'));
  let timing;
  try {
    timing = Object.fromEntries(Object.keys(sampleSizes).map(name => [name,measure(temp,name)]));
  } finally { rmSync(temp,{recursive:true,force:true}); }
  console.log(JSON.stringify({timing}));
  for (const [group, cases] of cohorts) {
    if (cases && (!cases.positive || !cases.negative ||
        (['independent','recheck'].includes(group) && (!cases.direct || !cases.lifecycle)))) throw Error('Missing fixtures: '+group);
    const rows = [];
    const checks = {added:0, pairs:0, plain:0, structured:0, isolated:0, budgetChecks:0, observations:0};
    const result = runHoldout(store,
      (cwd, root, query, canRead) => store.readMemories(cwd).associations(root, query, canRead), cases,
      {group, select: input => compare(input, checks), observe: row => rows.push(row)});
    const failures = [...qualityFailures(group,result,rows), ...deliveryFailures({...checks,timing})];
    console.log(JSON.stringify({group,checks,controls:result.controls,...summarize(rows),failures,
      ...(flags.has('--details') ? {failed:result.failed,rows} : {})}));
    if (flags.has('--strict-delivery') && failures.length) process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
