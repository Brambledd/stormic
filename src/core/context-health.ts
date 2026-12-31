import { exclusionReason } from './compaction.js';
import { DEFAULT_CONTEXT_POLICY } from './config.js';
import { assembleTurnPrompts } from './context.js';
import { currentWindow, SAMPLE_TTL, windowReading } from './context-capacity.js';
import type {
  AgentConfig,
  AgentContextGapRange,
  AgentContextHealth,
  AgentRuntimeState,
  AgentSessionSlot,
  BrainstormConfig,
  ContextCoverage,
  Message,
  PermissionMode,
  RoomContextHealth,
  SessionCompaction,
  TokenUsage,
  WindowSample,
} from './types.js';

function tokenUsageTotal(usage?: TokenUsage): number {
  if (!usage) return 0;
  if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens) && usage.totalTokens >= 0) {
    return usage.totalTokens;
  }
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

export const WINDOW_ATTENTION_THRESHOLD = 0.78;
export const HANDOFF_AUTO_THRESHOLD = 0.85;
export const AUTO_COMPACT_THRESHOLD = 0.8;
export const GAP_ATTENTION_COUNT = 8;

const SYNTHETIC_PROBE_AGENT: AgentConfig = {
  id: '__context_probe__',
  name: 'Probe',
  adapter: 'codex',
  aliases: [],
  role: 'context probe',
  enabled: true,
};

export interface ComputeRoomContextHealthInput {
  readonly messages: readonly Message[];
  readonly ordered?: boolean;
  readonly agents: readonly AgentConfig[];
  readonly agentStates: ReadonlyMap<string, AgentRuntimeState>;
  readonly activeCompaction?: SessionCompaction;
  readonly budgetChars: number;
  readonly historyBudgetOverride?: number;
  readonly codexWindowFor?: (agent: AgentConfig, sample?: WindowSample) => AgentContextHealth['codexWindow'];
  readonly permissionMode: PermissionMode;
  readonly pinnedBrief?: string;
  readonly contextPolicy?: BrainstormConfig['contextPolicy'];
  readonly maintenanceRunning?: boolean;
  readonly autoCompactPausedReason?: string;
  readonly canHandoffAgent?: (agent: AgentConfig, slot: AgentSessionSlot | undefined) => boolean;
  readonly now?: number;
}

export interface GapSummary {
  readonly gapCount: number;
  readonly recallableGapCount: number;
  readonly summarizedGapCount: number;
  readonly gapRanges: readonly AgentContextGapRange[];
}

/**
 * Partition coverage gaps against the active compaction boundary.
 * Gaps at or before `compactedUpToSeq` are classified as `summarized` so they
 * no longer trigger active gap warnings once a verified milestone covers them.
 */
export function summarizeCoverageGaps(
  coverage: ContextCoverage | undefined,
  compactedUpToSeq: number,
): GapSummary {
  if (!coverage?.gaps?.length) {
    return { gapCount: 0, recallableGapCount: 0, summarizedGapCount: 0, gapRanges: [] };
  }
  let gapCount = 0;
  let recallableGapCount = 0;
  let summarizedGapCount = 0;
  const gapRanges: AgentContextGapRange[] = [];

  for (const gap of coverage.gaps) {
    if (gap.end < gap.start) continue;
    if (compactedUpToSeq > 0 && gap.end <= compactedUpToSeq) {
      const count = gap.end - gap.start + 1;
      summarizedGapCount += count;
      gapRanges.push({ start: gap.start, end: gap.end, kind: 'summarized', recallable: false });
      continue;
    }
    if (compactedUpToSeq > 0 && gap.start <= compactedUpToSeq && gap.end > compactedUpToSeq) {
      const covered = compactedUpToSeq - gap.start + 1;
      summarizedGapCount += covered;
      gapRanges.push({ start: gap.start, end: compactedUpToSeq, kind: 'summarized', recallable: false });
      const activeStart = compactedUpToSeq + 1;
      const activeCount = gap.end - activeStart + 1;
      gapCount += activeCount;
      if (gap.recallable) recallableGapCount += activeCount;
      gapRanges.push({ start: activeStart, end: gap.end, kind: gap.kind, recallable: gap.recallable });
      continue;
    }
    const count = gap.end - gap.start + 1;
    gapCount += count;
    if (gap.recallable) recallableGapCount += count;
    gapRanges.push({ start: gap.start, end: gap.end, kind: gap.kind, recallable: gap.recallable });
  }

  return { gapCount, recallableGapCount, summarizedGapCount, gapRanges };
}

/**
 * Count complete conversational turns (user prompt followed by at least one agent reply)
 * among uncompacted source messages.
 */
export function countCompleteTurns(sources: readonly Message[]): number {
  let turns = 0;
  let sawUser = false;
  let sawReply = false;
  for (const m of sources) {
    if (m.role === 'user') {
      if (sawUser && sawReply) turns += 1;
      sawUser = true;
      sawReply = false;
    } else if (m.role === 'agent' && sawUser) {
      sawReply = true;
    }
  }
  if (sawUser && sawReply) turns += 1;
  return turns;
}

function detectUnfinishedDraft(messages: readonly Message[], maintenanceRunning: boolean): string | undefined {
  if (maintenanceRunning) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.phase === 'session:compaction' || m.meta?.compactionOutput) {
      const match = m.phase?.match(/^里程碑压缩草稿 (\d+\/\d+)$/);
      return match?.[1];
    }
  }
  return undefined;
}

function buildAgentHealth(
  agent: AgentConfig,
  slot: AgentSessionSlot | undefined,
  slotKind: 'primary' | 'observer',
  lastCompactedSeq: number,
  autoHandoffEnabled: boolean,
  canHandoff: boolean,
  now: number,
  codexWindowFor: ComputeRoomContextHealthInput['codexWindowFor'],
): AgentContextHealth {
  const bound = Boolean(slot?.sessionId && slot?.binding);
  const sample = bound ? currentWindow(slot?.windowSample, now) : undefined;
  const lastWindowSample = bound && !sample ? windowReading(slot?.windowSample ?? slot?.lastWindowSample, now) : undefined;
  const usageRatio =
    sample && sample.windowTokens > 0 ? sample.usedTokens / sample.windowTokens : undefined;
  const confidence = sample ? 'measured' : 'unknown';
  const cumulativeTokens = tokenUsageTotal(slot?.lastCumulativeUsage);
  const gaps = summarizeCoverageGaps(slot?.coverage, lastCompactedSeq);
  const autoHandoffImminent = Boolean(
    autoHandoffEnabled && bound && usageRatio !== undefined && usageRatio >= HANDOFF_AUTO_THRESHOLD,
  );
  const pendingHandoff = Boolean(bound && (slot?.pendingHandoff || autoHandoffImminent));
  const needsAttention = Boolean(
    (usageRatio !== undefined && usageRatio >= WINDOW_ATTENTION_THRESHOLD) ||
      gaps.gapCount >= GAP_ATTENTION_COUNT,
  );

  return {
    agentId: agent.id,
    agentName: agent.name,
    slot: slotKind,
    bound,
    ...(sample ? {
      windowTokens: sample.windowTokens, usedTokens: sample.usedTokens,
      sampledAt: sample.sampledAt, sampleExpiresAt: sample.sampledAt + SAMPLE_TTL,
    } : {}),
    ...(lastWindowSample ? { lastWindowSample } : {}),
    ...(agent.adapter === 'codex' && codexWindowFor ? { codexWindow: codexWindowFor(agent, sample) } : {}),
    ...(autoHandoffEnabled && canHandoff ? { autoHandoffThreshold: HANDOFF_AUTO_THRESHOLD } : {}),
    ...(usageRatio !== undefined ? { usageRatio } : {}),
    confidence,
    cumulativeTokens,
    lastSeenSeq: slot?.lastSeenSeq ?? 0,
    gapCount: gaps.gapCount,
    recallableGapCount: gaps.recallableGapCount,
    summarizedGapCount: gaps.summarizedGapCount,
    gapRanges: gaps.gapRanges,
    pendingHandoff,
    autoHandoffImminent,
    canHandoff,
    needsAttention,
  };
}

/**
 * Pure projection of a room's 3-layer context health:
 * 1) Shared room history pressure (cold-start simulation via `assembleTurnPrompts`)
 * 2) Per-agent native thread occupancy (never conflating cumulative tokens with window ratio)
 * 3) Persistent coverage gaps per member (remaining visible even after 0-drop delta turns)
 */
export function computeRoomContextHealth(input: ComputeRoomContextHealthInput): RoomContextHealth {
  const now = input.now ?? Date.now();
  const lastCompactedSeq = input.activeCompaction?.upToSeq ?? 0;
  const budgetChars = Math.max(1000, input.budgetChars);
  const policy = input.contextPolicy;
  const autoHandoffEnabled = (policy?.autoHandoff ?? DEFAULT_CONTEXT_POLICY.autoHandoff) === true;
  const autoCompactEnabled = (policy?.autoCompact ?? DEFAULT_CONTEXT_POLICY.autoCompact) === true;
  const maintenanceRunning = input.maintenanceRunning === true;

  const uncompactedSources: Message[] = [];
  let uncompactedChars = 0;
  for (const m of input.messages) {
    if (m.seq <= lastCompactedSeq) continue;
    if (exclusionReason(m)) continue;
    uncompactedSources.push(m);
    uncompactedChars += m.content.length;
  }

  let projectedDropped = 0;
  let projectedTruncated = 0;
  if (input.messages.length > 0) {
    const probeAgent = input.agents[0] ?? SYNTHETIC_PROBE_AGENT;
    const simulated = assembleTurnPrompts({
      agent: probeAgent,
      allAgents: input.agents.length ? input.agents : [probeAgent],
      scenario: 'free-pass',
      messages: input.messages,
      view: { end: input.messages.length, total: input.messages.length, ordered: input.ordered ?? true },
      permissionMode: input.permissionMode,
      lastSeenSeq: 0,
      hasNativeSession: false,
      sessionState: 'fresh',
      budgetChars,
      ...(input.pinnedBrief ? { pinnedBrief: input.pinnedBrief } : {}),
      ...(input.activeCompaction ? { activeCompaction: input.activeCompaction } : {}),
    });
    projectedDropped = simulated.summary.droppedMessages;
    projectedTruncated = simulated.summary.truncatedMessages;
  }

  const budgetUsageRatio = Number((uncompactedChars / budgetChars).toFixed(4));
  const recentCompleteTurns = countCompleteTurns(uncompactedSources);
  const unfinishedDraft = detectUnfinishedDraft(input.messages, maintenanceRunning);
  const needsCompaction =
    uncompactedSources.length > 0 &&
    (projectedDropped >= GAP_ATTENTION_COUNT || uncompactedChars / budgetChars >= AUTO_COMPACT_THRESHOLD);

  const agents: AgentContextHealth[] = [];
  for (const agent of input.agents) {
    const state = input.agentStates.get(agent.id);
    const canPrimary = input.canHandoffAgent ? input.canHandoffAgent(agent, state) : false;
    agents.push(
      buildAgentHealth(agent, state, 'primary', lastCompactedSeq, autoHandoffEnabled, canPrimary, now, input.codexWindowFor),
    );
    if (state?.observerSession?.sessionId && state.observerSession.binding) {
      agents.push(
        buildAgentHealth(agent, state.observerSession, 'observer', lastCompactedSeq, autoHandoffEnabled, false, now, input.codexWindowFor),
      );
    }
  }

  let maxWindowRatio = 0;
  let maxGapCount = 0;
  for (const a of agents) {
    if (a.usageRatio !== undefined && a.usageRatio > maxWindowRatio) {
      maxWindowRatio = a.usageRatio;
    }
    if (a.gapCount > maxGapCount) {
      maxGapCount = a.gapCount;
    }
  }

  let attentionReason: RoomContextHealth['attentionReason'];
  let attentionPercent: number | undefined;
  let attentionCount: number | undefined;

  if (maxWindowRatio >= WINDOW_ATTENTION_THRESHOLD) {
    attentionReason = 'window';
    attentionPercent = Math.round(maxWindowRatio * 100);
  } else if (needsCompaction) {
    attentionReason = 'history';
    attentionCount = projectedDropped > 0 ? projectedDropped : uncompactedSources.length;
    attentionPercent = Math.round(budgetUsageRatio * 100);
  } else if (maxGapCount >= GAP_ATTENTION_COUNT) {
    attentionReason = 'gaps';
    attentionCount = maxGapCount;
  } else if (unfinishedDraft) {
    attentionReason = 'unfinished';
  }

  return {
    computedAt: now,
    history: {
      totalMessages: input.messages.length,
      uncompactedMessages: uncompactedSources.length,
      uncompactedChars,
      historyBudgetChars: budgetChars,
      historyBudgetOverride: input.historyBudgetOverride,
      autoCompactThreshold: AUTO_COMPACT_THRESHOLD,
      budgetUsageRatio,
      lastCompactedSeq,
      coveredMessageCount: input.activeCompaction?.coveredMessageCount ?? 0,
      projectedDropped,
      projectedTruncated,
      recentCompleteTurns,
      ...(unfinishedDraft ? { unfinishedDraft } : {}),
      maintenanceRunning,
      autoCompactEnabled,
      ...(input.autoCompactPausedReason ? { autoCompactPausedReason: input.autoCompactPausedReason } : {}),
      needsCompaction,
    },
    agents,
    needsAttention: attentionReason !== undefined,
    ...(attentionReason ? { attentionReason } : {}),
    ...(attentionPercent !== undefined ? { attentionPercent } : {}),
    ...(attentionCount !== undefined ? { attentionCount } : {}),
  };
}
