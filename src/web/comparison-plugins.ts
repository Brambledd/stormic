// Optional checkout experiment. The Node-only distribution does not bundle Cordis.
export function comparisonPluginsEnabled(remote: boolean, desktop: boolean) {
  return !remote && !desktop && process.env.STORMIC_CORDIS_COMPARISON === '1';
}

export function isComparisonMode(mode: unknown) {
  return mode === 'a' || mode === 'b' || mode === 'ab' || mode === 'shadow';
}

export async function comparisonPresentation(scope: string, mode: unknown, consensus: number, divergences: number) {
  if (!isComparisonMode(mode)) return {};
  try {
    // Fixed relative to the server, never resolved from the user's project or request.
    const entry = new URL('../../experiments/cordis/display.ts', import.meta.url);
    const { renderComparison } = await import(entry.href);
    const presentation = await renderComparison(scope, { consensus, divergences }, mode);
    if (mode === 'shadow') return {};
    return { presentation };
  } catch {
    return { presentationFailed: true };
  }
}
