import { createPluginTask } from '../core/plugin-task.js';

// Optional checkout experiment. The Node-only distribution does not bundle Cordis.
export function comparisonPluginsEnabled(remote: boolean, desktop: boolean) {
  return !remote && !desktop && process.env.STORMIC_CORDIS_COMPARISON === '1';
}

export function isComparisonMode(mode: unknown) {
  return mode === 'a' || mode === 'b' || mode === 'ab' || mode === 'shadow';
}

export async function comparisonPresentation(
  scope: string, mode: unknown, consensus: number, divergences: number, activation: AbortSignal,
) {
  if (!isComparisonMode(mode)) return {};
  if (activation.aborted) return {};
  try {
    // The current chain has at most one middleware and one provider.
    const task = createPluginTask(activation, 2, 1000);
    // Fixed relative to the server, never resolved from the user's project or request.
    const entry = new URL('../../experiments/cordis/display.ts', import.meta.url);
    const { renderComparison } = await import(entry.href);
    task.check();
    const presentation = await renderComparison(scope, { consensus, divergences }, mode, task);
    task.check();
    if (mode === 'shadow') return {};
    return { presentation };
  } catch {
    return { presentationFailed: true };
  }
}
