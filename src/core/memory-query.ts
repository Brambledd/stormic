import { concepts, type Concept } from './memory-association.js';

export function buildAssociationQuery(original: string) {
  const explicit = concepts(original.slice(0, 2000));
  const inferred: Concept[] = [];
  if (explicit.includes('load.all') && !explicit.includes('memory.peak')) inferred.push('memory.peak');
  return { original, explicit, inferred };
}

// Only structured fields may participate. Never tokenize a generated plan or summary.
export function buildGoalMemoryQuery(input: Record<string, unknown>): string {
  const parts = new Set<string>();
  const add = (value: unknown, limit: number) => {
    if (typeof value === 'string' && value.trim()) parts.add(value.trim().slice(0, limit));
  };
  const failure = input.failure as Record<string, unknown> | undefined;
  if (input.replan === true && failure?.source === 'verifier' && failure.current === true &&
      failure.resolved === false && failure.category === 'lock_contention') add(failure.category, 160);
  add(input.title, 240);
  add(input.goal, 1300);
  if (Array.isArray(input.files)) {
    const files = input.files.filter((file): file is string => typeof file === 'string')
      .map(file => file.trim()).filter(file => file && !parts.has(file) &&
        !/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(file));
    add([...new Set(files)].join('\n'), 260);
  }
  return [...parts].join('\n').slice(0, 2000);
}
