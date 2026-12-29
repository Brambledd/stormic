import { verifierName } from './state.js';
import { t } from './i18n.js';
const field = key => document.getElementById('wf-' + key);
const value = key => field(key).value.trim();
let verifiers = [], limit = 0, targets = new Set(), signature;

export function loadIteration(flow, members, resources) {
  verifiers = resources.verifiers || [];
  limit = resources.callBudget || 0;
  const config = flow.iteration || {};
  field('mode').value = flow.iteration ? 'iterate' : 'once';
  field('advanced').open = !!(config.feedbackTargets || config.plateau);
  targets = new Set(config.feedbackTargets);
  signature = undefined;
  const populate = (key, list, saved) => {
    field(key).replaceChildren(...list.map(([id, label]) => new Option(label, id)));
    if (saved && !list.some(([id]) => id === saved)) field(key).add(new Option(t('不可用 · ') + saved, saved));
    if (saved) field(key).value = saved;
  };
  populate('reviewer', [['', t('自动选择')], ...members.map(m => [m.id, m.name])], config.reviewerId);
  populate('verifier', [['', t('选择验证器')], ...verifiers.map(v => [v.id, verifierName(v)])], config.verifierId);
  for (const [key, val] of Object.entries({
    criteria: config.criteria, evaluation: config.evaluation || 'review', score: config.field,
    direction: config.direction || 'max', target: config.target, rounds: config.maxRounds ?? 3,
    minutes: config.minutes, plateau: config.plateau,
  })) field(key).value = val ?? '';
}

export function readIteration() {
  if (value('mode') !== 'iterate') return undefined;
  const evaluation = value('evaluation');
  const result = { maxRounds: Number(value('rounds')), evaluation };
  if (value('criteria')) result.criteria = value('criteria');
  if (value('minutes')) result.minutes = Number(value('minutes'));
  if (value('plateau')) result.plateau = Number(value('plateau'));
  if (targets.size) result.feedbackTargets = [...targets];
  if (evaluation === 'metric') {
    result.field = value('score');
    result.direction = value('direction');
    if (value('target')) result.target = Number(value('target'));
  }
  if (evaluation === 'review' && value('reviewer')) result.reviewerId = value('reviewer');
  if (evaluation === 'verifier') result.verifierId = value('verifier');
  return result;
}

export function refreshIteration(sorted, terminal, stepName, dispatchModes, edges, members) {
  const group = field('recipients');
  const choices = sorted.flatMap((n, i) => n.kind === 'collect' ? [] : [[n.id, (i + 1) + ' · ' + stepName(n)]]);
  const next = JSON.stringify(choices);
  if (signature !== next) {
    signature = next;
    targets = new Set([...targets].filter(id => choices.some(c => c[0] === id)));
    group.replaceChildren(...choices.map(([id, title]) => {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = targets.has(id);
      input.oninput = () => input.checked ? targets.add(id) : targets.delete(id);
      label.append(input, title);
      return label;
    }));
  }
  const config = readIteration();
  field('loop').hidden = !config;
  if (!config) return {};
  const review = config.evaluation === 'review', metric = config.evaluation === 'metric';
  field('reviewer-label').hidden = !review;
  field('metric').hidden = !metric;
  field('verifier-label').hidden = config.evaluation !== 'verifier';
  const defaultReviewer = terminal?.agentId || sorted[0]?.agentId;
  field('reviewer').options[0].text = t('自动 · ') + (members.find(m => m.id === defaultReviewer)?.name || t('待选成员'));
  const perRound = sorted.reduce((count, node) => {
    if (node.kind === 'collect') return count;
    const max = dispatchModes[node.output]?.[1];
    const exclusive = max ? edges.filter(e => e.from === node.id && sorted.some(n => n.id === e.to && n.kind !== 'collect') &&
      edges.filter(link => link.to === e.to).length === 1).length : 0;
    return count + 1 + 2 * (node.revisions || 0) - Math.max(0, exclusive - (max || 0));
  }, Number(review));
  const verifier = verifiers.find(v => v.id === config.verifierId);
  let error;
  if (!config.maxRounds || ['rounds', 'minutes', 'plateau', ...(metric ? ['target'] : [])].some(k => !field(k).validity.valid)) {
    error = t('请检查轮次、时间与数值范围。');
  } else if (review && config.reviewerId && !members.some(m => m.id === config.reviewerId)) error = t('请重新选择可用的评审成员。');
  else if (metric && (!config.field || terminal?.output !== 'json')) error = t('请将末步设为 JSON 输出并填写数值字段。');
  else if (config.evaluation === 'decision' && terminal?.output !== 'decision') error = t('请将末步设为评审决策。');
  else if (config.evaluation === 'verifier' && !verifier) error = t('请选择可用的只读验证器。');
  const budgetError = limit && perRound > limit ? t('每轮最多调用 ') + perRound + t(' 次，超过房间限制 ') + limit + t(' 次。') : '';
  const cost = t('每轮最多 ') + perRound + t(' 次调用') + (review ? t('（含评审）') : '') +
    t('，总计最多 ') + Math.min(limit || Infinity, perRound * config.maxRounds) + t(' 次。') +
    (limit && perRound * config.maxRounds > limit ? t('剩余额度不足一轮会提前停止。') : '') +
    (verifier ? t('\n每轮执行 ') + verifier.command : '');
  field('estimate').textContent = error || budgetError || cost;
  field('estimate').dataset.error = String(!!(error || budgetError));
  return { error, budgetError };
}

export function confirmIteration(config) {
  if (config?.evaluation !== 'verifier') return true;
  const verifier = verifiers.find(v => v.id === config.verifierId);
  return !!verifier && window.confirm(t('允许在当前工作区每轮执行一次以下命令，最多 ') + config.maxRounds + t(' 次？\n') + verifier.command);
}

export function selectRound(runId, messages, progress, end) {
  const picker = field('round');
  field('history').hidden = !progress?.round;
  if (!progress?.round) return progress;
  const history = messages.filter(m => m.phase === 'workflow:round' && m.meta?.runId === runId);
  const best = end?.meta?.bestRound || progress.bestRound;
  const current = progress.round;
  const selected = Number(picker.value) || (end && best) || current;
  const options = [new Option(end && best ? t('最佳交付 · 第 ') + best + t(' 轮') : t('最新 · 第 ') + current + t(' 轮'), '')];
  for (let i = current; i > 0; i--) {
    const summary = history.find(m => m.meta.round === i)?.meta.summary;
    options.push(new Option(t('第 ') + i + t(' 轮') + (summary?.score !== undefined ? ' · ' + summary.score : '') +
      (i === best ? t(' · 最佳') : ''), i));
  }
  const previous = picker.value;
  if (options.map(o => o.text).join() !== Array.from(picker.options, o => o.text).join()) {
    picker.replaceChildren(...options);
    picker.value = previous;
  }
  const record = history.find(m => m.meta.round === selected);
  field('assessment').textContent = [
    t('本次运行共调用 ') + progress.calls + t(' 次'),
    selected === current && progress.evaluating && !end && t('正在评价本轮交付…'),
    record?.meta.summary.feedback,
    record && t('交付 #') + record.meta.summary.seqs.join('、#'),
    !end && selected !== current && progress.steps.some(s => s.status === 'approval') && t('最新轮次等待审批'),
  ].filter(Boolean).join('\n');
  return selected === current ? progress : { round: selected, steps: record?.meta.steps || [] };
}
