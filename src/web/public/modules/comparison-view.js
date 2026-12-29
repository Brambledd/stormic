import { apiFetch, scopeKey, state } from './state.js';

const modes = new Map();
export const viewLabels = {
  off: '原版', shadow: '仅观察', a: 'A · 分歧优先', b: 'B · 分歧计数', ab: 'A+B · 分歧优先并计数',
};

export function comparisonMode() {
  if (state.comparisonPlugins) return modes.get(scopeKey()) ?? 'off';
}

// {} keeps the original, null also asks the panel to explain the fallback.
function checkedView(mode, data, counts) {
  if (mode === 'off') return {};
  if (data?.ok !== true || data.presentationFailed) return null;
  if (mode === 'shadow') return {};
  const view = data.presentation;
  if (!view || Object.keys(view).some(key => !['order', 'badge', 'sources'].includes(key))) return null;
  const { order, badge, sources } = view;
  const sections = Object.keys(counts).filter(key => counts[key] > 0);
  if (!Array.isArray(order) || order.length !== sections.length || !sections.every(key => order.includes(key))) return null;
  if (badge !== undefined && badge !== counts.divergences) return null;
  if (!Array.isArray(sources) || sources.length !== mode.length ||
      !sources.every(s => typeof s === 'string' && /^[AB]@[0-9]{1,8}$/.test(s)) ||
      ![...mode].every(id => sources.some(s => s[0] === id.toUpperCase()))) return null;
  return view;
}

export function watchComparisonView(mode, response, valid, render) {
  const { consensus, divergences } = response.comparison;
  const counts = { consensus: consensus.length, divergences: divergences.length };
  let latest = 0;
  render(checkedView(mode, response, counts));
  return async choice => {
    if (!valid() || !state.comparisonPlugins || !Object.hasOwn(viewLabels, choice)) return;
    const request = ++latest;
    modes.set(scopeKey(), choice);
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
