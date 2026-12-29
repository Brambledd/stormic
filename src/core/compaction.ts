import { createHash } from 'node:crypto';
import type { Message, SessionCompaction } from './types.js';

/** A canonical stream including quoted text. Offsets count UTF-16 code units. */
function sourceText(m: Message): string {
  const quote = m.meta?.quote as { excerpt?: string; senderName?: string; seq?: number } | undefined;
  const excerpt = typeof quote?.excerpt === 'string'
    ? '> 引用 ' + (quote.senderName ?? '') + (quote.seq ? ' #' + quote.seq : '') + '\n' + quote.excerpt + '\n' : '';
  return '### #' + m.seq + ' ' + m.senderName + (m.phase ? ' [' + m.phase + ']' : '') + '\n' + excerpt + m.content;
}

/** Greedily fill a bounded stream. Roll back every fragment of the first message that cannot finish. */
export function packSources(sources: readonly Message[], batchChars: number, limit = 4) {
  const parts: { firstSeq: number; offset: number; text: string }[] = [];
  let count = 0;
  if (!Number.isSafeInteger(batchChars) || batchChars < 2 || !Number.isInteger(limit) || limit < 1 || limit > 4) return { count, parts };
  for (const source of sources) {
    const original = parts.length;
    const prior = parts.at(-1)?.text;
    const text = (count ? '\n\n' : '') + sourceText(source);
    let offset = 0;
    while (offset < text.length) {
      let part = parts.at(-1);
      if (!part || part.text.length === batchChars ||
          (batchChars - part.text.length === 1 && text.codePointAt(offset)! > 0xffff)) {
        if (parts.length === limit) break;
        part = { firstSeq: source.seq, offset, text: '' };
        parts.push(part);
      }
      let end = Math.min(offset + batchChars - part.text.length, text.length);
      if (end < text.length && text.codePointAt(end - 1)! > 0xffff) end--;
      part.text += text.slice(offset, end);
      offset = end;
    }
    if (offset < text.length) {
      parts.length = original;
      if (prior !== undefined) parts[original - 1]!.text = prior;
      break;
    }
    count++;
  }
  return { count, parts };
}

export function batchLayout(batchChars: number, parts: ReturnType<typeof packSources>['parts']) {
  return { batchChars, batches: parts.map(({ firstSeq, offset, text }) => ({
    firstSeq, offset, length: text.length, digest: createHash('sha256').update(text).digest('hex'),
  })) };
}

// Generated summaries may overrun a model's target. Never apply this to source
// messages: the verified layout still requires every covered input in full.
function excerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 1) return limit > 0 ? '…' : '';
  const left = Math.ceil((limit - 1) / 2);
  const right = text.length - (limit - 1 - left);
  return text.slice(0, left).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…' +
    text.slice(right).replace(/^[\uDC00-\uDFFF]/, '').trimStart();
}

function fitSection(body: string, limit: number): string {
  if (body.length <= limit) return body;
  // Prefer whole bullets. Only break a long paragraph at sentence boundaries.
  const items = body.split('\n').flatMap(line => line.length <= limit ? [line] :
    [...new Set(line.split(/(?<=[。！？；])|(?<=[.!?;])\s+/).filter(Boolean))]);
  const important = /禁止|不得|必须|约束|风险|未决|待办|下一步|共识|决定|结论|\b(?:P0|must|never|risk|decision|pending|todo|next steps?)\b/i;
  const ranked = items.map((text, index) => ({
    text, index,
    score: (important.test(text) ? 4 : 0) + (index === 0 || index === items.length - 1 ? 2 : 0) +
      (/#\d+/.test(text) ? 1 : 0),
  })).sort((a, b) => b.score - a.score);
  const kept = new Map<number, string>();
  let remaining = limit;
  for (const { text, index, score } of ranked) {
    const available = remaining - (kept.size ? 1 : 0);
    if (available <= 0) break;
    if (text.length <= available) {
      kept.set(index, text);
      remaining = available - text.length;
    } else if (text.length > limit && score >= 4 && !kept.size) {
      // A single oversized constraint should not lose to short incidental details.
      const otherChars = body.length - text.length;
      const part = excerpt(text, Math.max(Math.ceil(limit / 2), limit - otherChars));
      kept.set(index, part);
      remaining -= part.length;
    }
  }
  const skipped = ranked.find(item => !kept.has(item.index));
  if (skipped && (!kept.size || remaining >= 40)) {
    kept.set(skipped.index, excerpt(skipped.text, remaining - (kept.size ? 1 : 0)));
  }
  return items.map((_, i) => kept.get(i)).filter(Boolean).join('\n');
}

export function fitCompactionText(raw: string, limit: number): string {
  const text = raw.trim();
  if (text.length <= limit) return text;
  // Deduplicate within a section only. A rejected proposal may also occur in
  // the decisions section with a different qualification.
  const sections: { heading: string; lines: Set<string> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/^#{1,6}\s+/.test(line) || /^\*\*[^*]{1,64}\*\*$/.test(line)) {
      sections.push({ heading: line.trim(), lines: new Set() });
    } else {
      if (!sections.length) sections.push({ heading: '', lines: new Set() });
      // Strip bold labels, not glob patterns or exponentiation in code spans.
      sections.at(-1)!.lines.add(line.trimEnd().replace(/(^|\s)\*\*([^\s*][^*\x60]*?)\*\*(?=[\s：:，,。]|$)/g, '$1$2'));
    }
  }
  // Reserve the headings first, then let short sections donate their unused
  // share so a long introduction cannot displace constraints or next steps.
  const blocks = sections.map(({ heading, lines }) => ({
    prefix: heading && lines.size ? heading + '\n' : heading, body: [...lines].join('\n'),
  }));
  let room = limit - (blocks.length - 1) - blocks.reduce((sum, b) => sum + b.prefix.length, 0);
  const bodies = blocks.filter(b => b.body).sort((a, b) => a.body.length - b.body.length);
  if (room < 8 * bodies.length) return excerpt(text, limit);
  for (const [i, block] of bodies.entries()) {
    block.body = fitSection(block.body, Math.floor(room / (bodies.length - i)));
    room -= block.body.length;
  }
  return blocks.map(b => b.prefix + b.body).join('\n').trim() || excerpt(text, limit);
}

/** Reserve space for the final join, instructions and outputs. A zero wave limit means unlimited. */
export function planBatches(sources: readonly Message[], budget: number, previous: string,
  limits: { maxTurns: number; maxTokens: number }, systemBytes: number) {
  // Even a small context must have room for the instructions and delimiters.
  const reserve = Math.max(192, Math.min(512, Math.floor(budget / 4)));
  const available = Math.floor(budget - reserve - previous.length);
  const limit = limits.maxTurns ? Math.min(4, Math.max(1, limits.maxTurns - 1)) : 4;
  // A UTF-8 byte per token is deliberately conservative when no tokenizer is available.
  const tokenBudget = limits.maxTokens || Infinity;
  const fixed = systemBytes + 1024;
  const output = Math.min(1200, Math.floor(budget / 3));
  const finalCost = fixed + Buffer.byteLength(previous) + 3 * output;
  let best: ReturnType<typeof packSources> & { batchChars: number; partLimit: number; finalLimit: number } | undefined;
  for (let n = 1; n <= limit; n++) {
    const mergeShare = Math.floor(available / n) - 48;
    const partLimit = Math.min(1000, mergeShare);
    if (n > 1 && partLimit < 64) break;
    const overhead = finalCost + (n > 1 ? n * (fixed + 6 * partLimit + 128) : 0);
    const batchChars = Math.min(n === 1 ? available : budget - reserve, Math.floor((tokenBudget - overhead) / (3 * n)));
    const packed = packSources(sources, batchChars, n);
    if (!packed.count || packed.parts.length !== n) continue;
    if (!best || packed.count > best.count) best = { ...packed, batchChars, partLimit, finalLimit: output };
    if (packed.count === sources.length) break;
  }
  return best;
}

export interface CompactionTurnGroup {
  readonly startIndex: number;
  readonly endIndex: number; // inclusive
  readonly chars: number;
  readonly hasUser: boolean;
  readonly hasAgent: boolean;
}

/**
 * Partition source messages into atomic Q&A turn groups so a compaction cutoff
 * never splits a user prompt from its corresponding agent replies.
 */
export function groupSourceTurns(sources: readonly Message[]): CompactionTurnGroup[] {
  const groups: CompactionTurnGroup[] = [];
  let start = 0;
  let chars = 0;
  let hasUser = false;
  let hasAgent = false;
  for (let i = 0; i < sources.length; i += 1) {
    const m = sources[i]!;
    if (i > start && m.role === 'user') {
      groups.push({ startIndex: start, endIndex: i - 1, chars, hasUser, hasAgent });
      start = i;
      chars = 0;
      hasUser = false;
      hasAgent = false;
    }
    chars += sourceText(m).length;
    if (m.role === 'user') hasUser = true;
    else if (m.role === 'agent') hasAgent = true;
  }
  if (start < sources.length) {
    groups.push({ startIndex: start, endIndex: sources.length - 1, chars, hasUser, hasAgent });
  }
  return groups;
}

export interface SelectCompactionWindowOptions {
  /** Number of recent complete Q&A turns to protect as raw verbatim context (default 3). */
  readonly preserveRecentTurns?: number;
  /** Maximum share of budget that protected recent turns may occupy (default 0.75). */
  readonly targetKeepRatio?: number;
  /** When true (manual compaction on a short room), allow compressing all sources if nothing precedes the protected tail. */
  readonly allowCompressAll?: boolean;
}

/**
 * Select the prefix of uncompacted sources eligible for milestone compaction
 * while preserving recent complete Q&A turns within the target budget ratio.
 */
export function selectCompactionWindow(
  sources: readonly Message[],
  budget: number,
  options: SelectCompactionWindowOptions = {},
): {
  readonly eligible: readonly Message[];
  readonly preservedCount: number;
  readonly preservedTurns: number;
} {
  if (!sources.length) return { eligible: [], preservedCount: 0, preservedTurns: 0 };
  const preserveRecentTurns = Math.max(0, options.preserveRecentTurns ?? 3);
  if (preserveRecentTurns === 0) {
    return { eligible: sources, preservedCount: 0, preservedTurns: 0 };
  }
  const targetKeepRatio = Math.max(0.2, Math.min(0.8, options.targetKeepRatio ?? 0.6));
  const maxKeepChars = Math.floor(budget * targetKeepRatio);
  const maxSingleGroupChars = Math.floor(budget * Math.min(0.55, targetKeepRatio));
  const groups = groupSourceTurns(sources);

  let keptGroups = 0;
  let keptChars = 0;
  let cutIndex = sources.length;
  for (let g = groups.length - 1; g >= 0 && keptGroups < preserveRecentTurns; g -= 1) {
    const group = groups[g]!;
    // Keep a recent group only if it leaves ample headroom for the summary and next user turn.
    if (keptGroups > 0 && keptChars + group.chars > maxKeepChars) break;
    if (keptGroups === 0 && group.chars > maxSingleGroupChars) break;
    keptGroups += 1;
    keptChars += group.chars;
    cutIndex = group.startIndex;
  }

  if (cutIndex === 0) {
    if (options.allowCompressAll) {
      return { eligible: sources, preservedCount: 0, preservedTurns: 0 };
    }
    return { eligible: [], preservedCount: sources.length, preservedTurns: keptGroups };
  }

  return {
    eligible: sources.slice(0, cutIndex),
    preservedCount: sources.length - cutIndex,
    preservedTurns: keptGroups,
  };
}

/**
 * If a batch pack stops mid-turn (splitting a user prompt from its reply),
 * step back to the end of the preceding complete turn group and re-pack so
 * the verified `batchLayout` proof matches `verifiedHistory`.
 */
export function alignCompactionPack(
  sources: readonly Message[],
  packed: NonNullable<ReturnType<typeof planBatches>>,
): NonNullable<ReturnType<typeof planBatches>> {
  if (packed.count <= 0 || packed.count >= sources.length) return packed;
  const groups = groupSourceTurns(sources);
  const lastIdx = packed.count - 1;
  const splitGroup = groups.find((g) => g.startIndex <= lastIdx && lastIdx < g.endIndex);
  if (!splitGroup || splitGroup.startIndex === 0) return packed;
  const alignedCount = splitGroup.startIndex;
  const repacked = packSources(sources.slice(0, alignedCount), packed.batchChars, packed.parts.length);
  if (!repacked.count || repacked.count !== alignedCount || !repacked.parts.length) return packed;
  return {
    ...packed,
    count: repacked.count,
    parts: repacked.parts,
  };
}

export function isAside(m: Message): boolean {
  return m.phase === 'roundtable:aside' || m.meta?.aside === true;
}

export function isSummary(m: Message): boolean {
  return m.phase === 'session:compaction' || m.phase === '里程碑压缩' || m.meta?.compactionOutput === true;
}

export function exclusionReason(m: Message) {
  const status = m.meta?.status;
  return isSummary(m) ? 'summary' : isAside(m) ? 'aside'
    : status === 'failed' || status === 'canceled' ? status : undefined;
}

/** The manifest describes input delivery, never the semantic quality of the summary. */
export function planCompaction(messages: readonly Message[]) {
  const sources: Message[] = [];
  const exclusions: { seq: number; reason: string }[] = [];
  const hash = createHash('sha256');
  for (const m of messages) {
    const reason = exclusionReason(m);
    if (reason) exclusions.push({ seq: m.seq, reason });
    else sources.push(m);
    hash.update(JSON.stringify([m.seq, m.id, reason, m.role, m.senderId, m.senderName, m.phase, m.content, m.meta?.quote]));
  }
  return { sources, exclusions, digest: hash.digest('hex') };
}

/** Replay disjoint source ranges once. A legacy entry never replaces a verified prefix. */
export function verifiedHistory(messages: readonly Message[], entries: readonly SessionCompaction[]) {
  const history: SessionCompaction[] = [];
  if (!entries.length) return history;
  if (messages.some((m, i) => !Number.isSafeInteger(m.seq) || (i > 0 && messages[i - 1]!.seq >= m.seq))) return history;
  const positions = new Map(messages.map((m, i) => [m.seq, i]));
  let start = 0;
  for (const entry of entries) {
    const proof = entry.coverage;
    // A withdrawn memory can invalidate the previous summary. Recheck the entire
    // prefix from zero before accepting any replacement chain.
    const prev = proof?.restart ? undefined : history.at(-1);
    if (proof?.version !== 2 || proof.previousId !== prev?.id || !entry.summary?.trim()) continue;
    const end = positions.get(entry.upToSeq);
    const commit = positions.get(proof.committedSeq);
    if (end === undefined || (!proof.restart && end < start) || commit === undefined || commit <= end) continue;
    const output = messages[commit]!;
    if (!output.meta?.compactionOutput || output.content.trim() !== entry.summary) continue;
    const plan = planCompaction(messages.slice(proof.restart ? 0 : start, end + 1));
    if (proof.layout) {
      const { batchChars } = proof.layout;
      const packed = packSources(plan.sources, batchChars);
      if (packed.count !== plan.sources.length ||
          JSON.stringify(batchLayout(batchChars, packed.parts)) !== JSON.stringify(proof.layout)) continue;
    }
    if (plan.sources.at(-1)?.seq !== entry.upToSeq || proof.digest !== plan.digest ||
        JSON.stringify(proof.exclusions) !== JSON.stringify(plan.exclusions) ||
        entry.coveredMessageCount !== (prev?.coveredMessageCount ?? 0) + plan.sources.length) continue;
    history.push(entry);
    start = end + 1;
  }
  return history;
}
