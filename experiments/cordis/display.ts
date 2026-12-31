import type { PluginTask } from '../../src/core/plugin-task.ts';
import { countBadge, defaultProvider, divergenceFirst, type Counts } from './comparison.ts';
import { Context, openScope } from './runtime.ts';

// Requests own their entire tree. Nothing is registered in the application or room.
export async function renderComparison(scope: string, counts: Counts, mode: 'a' | 'b' | 'ab' | 'shadow', task: PluginTask) {
  const root = await openScope(new Context(), scope);
  try {
    await root.useDefault(defaultProvider);
    if (mode !== 'b') await root.replace([divergenceFirst]);
    if (mode !== 'a') await root.useBadge(countBadge);
    const { view, trace } = await root.present(counts, { task });
    if (trace.reason) throw new Error(trace.reason);
    return { ...view, sources: trace.steps.filter(step => step !== 'default@1') };
  } finally {
    await root.dispose();
  }
}
