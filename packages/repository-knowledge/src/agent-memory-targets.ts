import type { AgentMemoryCorrections } from "./agent-memory-corrections.js";
import {
  judgeAgentMemoryDeliveryTargets,
  type AgentMemoryDeliveryMeasure,
  type AgentMemoryDeliveryTargets,
  type AgentMemoryStoreSize,
} from "./agent-memory-delivery-targets.js";
import {
  AGENT_MEMORY_REPORT_MINIMUM,
  agentMemoryVerdict as verdict,
  type AgentMemoryVerdict,
} from "./agent-memory-verdict.js";
import type { KnowledgeUseCount } from "./knowledge-use-measurement.js";
import type { RepeatedMistakes } from "./repeated-mistakes.js";

export * from "./agent-memory-delivery-targets.js";
export { AGENT_MEMORY_REPORT_MINIMUM, type AgentMemoryVerdict } from "./agent-memory-verdict.js";

/**
 * The targets of the agent memory report (ADR-0726, "Agent memory performance") and whether a
 * window meets them. A target is judged only when the window has enough works or texts to judge
 * it; otherwise its verdict says why it is not judged, never `met` on no data. Pure.
 */

/** An agent given this many lesson texts should have used one. */
export const AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED = 5;

/** The share of delivered lesson texts that should be used. */
export const AGENT_MEMORY_USED_TARGET = 0.25;

/** The most a corrected share may be, as a part of the share before lessons. */
export const AGENT_MEMORY_CORRECTION_TARGET = 0.5;

export interface AgentMemoryTargets extends AgentMemoryDeliveryTargets {
  /** At most half the rate on the same paths before their lessons, over at least the minimum works. */
  readonly withLesson: { readonly target: number | null; readonly verdict: AgentMemoryVerdict };
  /** At most half the baseline's share of corrections that repeat a mistake (ADR-1060). */
  readonly repeated: {
    readonly share: number | null;
    readonly baselineShare: number | null;
    readonly target: number | null;
    readonly verdict: AgentMemoryVerdict;
  };
  /** At least a quarter of the lesson texts delivered, whether or not their session acknowledged. */
  readonly used: {
    readonly used: number;
    readonly delivered: number;
    readonly share: number | null;
    readonly verdict: AgentMemoryVerdict;
  };
  /** Every agent that received enough lesson texts used at least one. */
  readonly unusedAgents: {
    /** Agents that received at least `AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED` texts. */
    readonly received: number;
    readonly agents: readonly { readonly agentId: string; readonly delivered: number }[];
    readonly verdict: AgentMemoryVerdict;
  };
}

const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);

/** Texts that reached the agent's sessions, acknowledged or not. */
const delivered = (count: KnowledgeUseCount) => count.loaded + count.loadedUnacknowledged;

/**
 * Judged only when it holds whichever way the undecided corrections would go: a window whose
 * judge failed, or whose words are gone, is never met or missed on the rest alone.
 */
function judgeRepeated(
  { judged, share: repeatedShare, least, most }: RepeatedMistakes,
  baseline: RepeatedMistakes,
): AgentMemoryTargets["repeated"] {
  const baselineShare = baseline.share;
  const target = baselineShare === null ? null : baselineShare * AGENT_MEMORY_CORRECTION_TARGET;
  const decided = (): AgentMemoryVerdict => {
    if (judged < AGENT_MEMORY_REPORT_MINIMUM || least === null || most === null) return "too_few";
    if (baseline.judged < AGENT_MEMORY_REPORT_MINIMUM || target === null) return "no_baseline";
    if (most <= target) return "met";
    return least > target ? "missed" : "undecided";
  };
  return { share: repeatedShare, baselineShare, target, verdict: decided() };
}

/**
 * `byReceiver` counts lesson texts by the agent whose session received them. A text in a session
 * that never acknowledged counts as delivered and not used: use is claimed only when an
 * acknowledgement names it (invariant 3). The delivery and store targets come from
 * `judgeAgentMemoryDeliveryTargets`.
 */
export function judgeAgentMemoryTargets(input: {
  readonly corrections: AgentMemoryCorrections;
  readonly repeated: RepeatedMistakes;
  readonly baselineRepeated: RepeatedMistakes;
  readonly byReceiver: Readonly<Record<string, KnowledgeUseCount>>;
  readonly since: string;
  readonly until: string;
  readonly deliveries: readonly AgentMemoryDeliveryMeasure[];
  readonly sizes: readonly AgentMemoryStoreSize[];
  readonly notices: number;
}): AgentMemoryTargets {
  const { withLesson, beforeLesson } = input.corrections;
  const lessonTarget =
    beforeLesson.share === null ? null : beforeLesson.share * AGENT_MEMORY_CORRECTION_TARGET;
  const receivers = Object.entries(input.byReceiver);
  const used = receivers.reduce((sum, [, count]) => sum + count.used, 0);
  const texts = receivers.reduce((sum, [, count]) => sum + delivered(count), 0);
  const usedShare = share(used, texts);
  const enough = receivers.filter(
    ([, count]) => delivered(count) >= AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED,
  );
  const unused = enough
    .filter(([, count]) => count.used === 0)
    .map(([agentId, count]) => ({ agentId, delivered: delivered(count) }));
  return {
    ...judgeAgentMemoryDeliveryTargets(input),
    withLesson: {
      target: lessonTarget,
      verdict:
        withLesson.works < AGENT_MEMORY_REPORT_MINIMUM || withLesson.share === null
          ? "too_few"
          : beforeLesson.works < AGENT_MEMORY_REPORT_MINIMUM || lessonTarget === null
            ? "no_baseline"
            : verdict(withLesson.share <= lessonTarget),
    },
    repeated: judgeRepeated(input.repeated, input.baselineRepeated),
    used: {
      used,
      delivered: texts,
      share: usedShare,
      verdict:
        texts < AGENT_MEMORY_REPORT_MINIMUM || usedShare === null
          ? "too_few"
          : verdict(usedShare >= AGENT_MEMORY_USED_TARGET),
    },
    unusedAgents: {
      received: enough.length,
      agents: unused,
      verdict: enough.length === 0 ? "too_few" : verdict(unused.length === 0),
    },
  };
}
