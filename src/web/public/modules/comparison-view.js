import { apiFetch, scopeKey, state } from './state.js';

const modes = new Map();
export const viewLabels = {
  off: '原版', shadow: '仅观察', a: 'A · 分歧优先', b: 'B · 分歧计数', ab: 'A+B · 分歧优先并计数',
};

export function comparisonMode() {
  if (state.comparisonPlugins) return modes.get(scopeKey()) ?? 'off';
}

// A tab-local default for subsequent comparisons. Already rendered panels own their view.
export function setComparisonMode(choice) {
  const key = scopeKey();
  if (!key || !state.comparisonPlugins || !Object.hasOwn(viewLabels, choice)) return false;
  if (choice === 'off') modes.delete(key);
  else modes.set(key, choice);
  return true;
}

// {} keeps the original, null also asks the panel to explain the fallback.
function checkedView(mode, data, counts) {
  if (mode === 'off') return {};
  if (data?.ok !== true || data.presentationFailed) return null;
  if (mode === 'shadow') return {};
  const view = data.presentation;
  if (!view || Object.keys(view).some(key => !['order', 'badge', 'sources'].includes(key))) return null;
  const { order, badge, sources } = view;
  const sections = ['consensus', 'divergences'].filter(key => counts[key] > 0);
  if (mode.includes('a')) sections.reverse();
  if (!Array.isArray(order) || order.length !== sections.length || !sections.every((key, i) => order[i] === key)) return null;
  if (badge !== (mode.includes('b') && counts.divergences ? counts.divergences : undefined)) return null;
  // B wraps A. A valid source name in the wrong position is still the wrong chain.
  const chain = mode === 'ab' ? 'BA' : mode.toUpperCase();
  if (!Array.isArray(sources) || sources.length !== chain.length ||
      !sources.every((s, i) => typeof s === 'string' && s[0] === chain[i] && /^[AB]@[0-9]{1,8}$/.test(s))) return null;
  return view;
}

export function watchComparisonView(mode, response, valid, render) {
  const { consensus, divergences } = response.comparison;
  const counts = { consensus: consensus.length, divergences: divergences.length };
  let latest = 0;
  render(checkedView(mode, response, counts));
  return async choice => {
    if (!valid() || !setComparisonMode(choice)) return;
    const request = ++latest;
    if (choice === 'off') return render({});
    let data;
    try {
      data = await apiFetch('/api/compare-replies/view', {
        method: 'POST', body: JSON.stringify({ sessionId: state.sessionId, comparisonMode: choice, ...counts }),
      });
    } catch { /* Keep the comparison and fall back locally. */ }
    if (request === latest && valid()) render(checkedView(choice, data, counts));
  };
}
