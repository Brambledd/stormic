import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkflowIteration } from '../src/core/workflow-iteration.js';
import { Context } from '../experiments/cordis/runtime.js';
import { budgetFilter, rankReviewers, suggestReview } from '../experiments/cordis/review-routing.js';

const members = [
  { id: 'beta', score: 80, cost: 1, readOnly: true },
  { id: 'alpha', score: 95, cost: 3, readOnly: true },
];
let ctx: Context;
const controller = new AbortController();
const invoke = vi.fn(async (_id: string, _input: { permissionMode: 'read-only', prompt: string }) =>
  JSON.stringify({ improved: true, reached: true, feedback: '足够明确' }));
beforeEach(() => { ctx = new Context(); invoke.mockClear(); });
afterEach(async () => { await ctx.fiber.dispose(); });

it('replays a workflow review using a replaceable ranker and removable budget filter', async () => {
  await ctx.plugin(rankReviewers);
  const filter = await ctx.plugin(budgetFilter, { limit: 2 });
  const suggestion = suggestReview(ctx, members, controller.signal);
  expect(suggestion.trace).toEqual(['score:alpha,beta', 'over-budget:alpha', 'select:beta']);
  const iteration = new WorkflowIteration({ evaluation: 'review', maxRounds: 2 });
  await iteration.finish({ text: '修改重试规则', seqs: [1] }, [{ id: 'draft', inputs: [], status: 'completed' }],
    new Map(), '评审', 5000, controller.signal, {
      review: prompt => suggestion.replay(prompt, invoke), verify: async () => { throw Error(); },
    });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('beta', { permissionMode: 'read-only', prompt: expect.stringContaining('修改重试规则') });
  expect(iteration.history[0]?.reached).toBe(true);
  await expect(suggestion.replay('retry', invoke)).rejects.toThrow(/already used/);
  expect(invoke).toHaveBeenCalledTimes(1);
  await filter.dispose();
  const unfiltered = suggestReview(ctx, members, controller.signal);
  expect(unfiltered.trace).toEqual(['score:alpha,beta', 'select:alpha']);
  await unfiltered.replay('again', invoke);
  expect(invoke).toHaveBeenLastCalledWith('alpha', { permissionMode: 'read-only', prompt: 'again' });
});

it('pauses when the requested reviewer exceeds budget instead of silently switching', async () => {
  await ctx.plugin(rankReviewers);
  await ctx.plugin(budgetFilter, { limit: 2 });
  const plan = suggestReview(ctx, members, controller.signal, 'alpha');
  expect(plan.trace).toEqual(['score:alpha,beta', 'over-budget:alpha', 'suggest:beta', 'pause']);
  await expect(plan.replay('test', invoke)).rejects.toThrow(/confirmation/);
  expect(invoke).not.toHaveBeenCalled();
});

it('checks host capabilities even when a plugin proposes a writable reviewer', async () => {
  await ctx.plugin(local => { local.provide('reviewRank', () => [
    { id: 'alpha', readOnly: true, permissionMode: 'full', approval: 'never' },
  ]); });
  const host = Object.freeze({ ...members[1]!, readOnly: false });
  const plan = suggestReview(ctx, [host], controller.signal, 'alpha');
  expect(plan.trace).toEqual(['score:alpha', 'not-read-only:alpha', 'pause']);
  await expect(plan.replay('test', invoke)).rejects.toThrow(/read-only/);
  expect(host.readOnly).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
});

it('refuses a revoked or repeated suggestion before invoking the simulated adapter', async () => {
  await ctx.plugin(rankReviewers);
  const grant = new AbortController();
  const plan = suggestReview(ctx, members, grant.signal);
  grant.abort();
  await expect(plan.replay('test', invoke)).rejects.toThrow(/revoked/);
  await expect(plan.replay('retry', invoke)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
