import type { Context } from '@deepseek-ai/cordis';

// Offline only. No adapter registry, process launcher or write capability is available here.
type Candidate = { id: string, score: number, cost: number, readOnly: boolean };
type Replay = (id: string, input: { permissionMode: 'read-only', prompt: string }) => Promise<string>;

export function rankReviewers(ctx: Context) {
  ctx.provide('reviewRank', (scores: Pick<Candidate, 'id' | 'score'>[]) =>
    scores.sort((a, b) => b.score - a.score));
}

export function budgetFilter(ctx: Context, config: { limit: number }) {
  ctx.provide('reviewBudget', (ranked: Pick<Candidate, 'id' | 'cost'>[]) =>
    ranked.filter(item => item.cost <= config.limit).map(item => item.id));
}

export function suggestReview(ctx: Context, members: readonly Candidate[], signal: AbortSignal, requested?: string) {
  const rank: (input: Pick<Candidate, 'id' | 'score'>[]) => { id: string }[] = ctx.get('reviewRank');
  const filter: ((input: Pick<Candidate, 'id' | 'cost'>[]) => string[]) | undefined = ctx.get('reviewBudget');
  // Treat ranking as suggestions only. Re-read capabilities and costs from the host.
  const ids = rank(members.map(({ id, score }) => ({ id, score }))).map(item => item.id);
  const allowed = filter?.(ids.flatMap(id => {
    const member = members.find(item => item.id === id);
    return member ? [{ id, cost: member.cost }] : [];
  }));
  const trace = ['score:' + ids.join(',')];
  let needsConfirmation = false;
  const chosen = (requested === undefined ? ids : [requested]).find(id => {
    const member = members.find(item => item.id === id);
    if (!member?.readOnly) {
      trace.push('not-read-only:' + id);
      return false;
    }
    if (allowed && !allowed.includes(id)) {
      trace.push('over-budget:' + id);
      needsConfirmation = requested !== undefined;
      const alternative = allowed.find(other => members.some(item => item.id === other && item.readOnly));
      if (needsConfirmation && alternative) trace.push('suggest:' + alternative);
      return false;
    }
    return true;
  });
  trace.push(chosen ? 'select:' + chosen : 'pause');
  let used = false;
  return {
    trace,
    async replay(prompt: string, invoke: Replay) {
      if (signal.aborted || used) throw new Error('revoked or already used');
      used = true;
      if (needsConfirmation) throw new Error('confirmation required');
      if (!chosen || !members.find(item => item.id === chosen)?.readOnly) throw new Error('no read-only reviewer');
      return invoke(chosen, { permissionMode: 'read-only', prompt });
    },
  };
}
