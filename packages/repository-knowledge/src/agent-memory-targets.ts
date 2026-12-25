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

export * from "./agent-memory-delivery-targets.js";
export { AGENT_MEMORY_REPORT_MINIMUM, type AgentMemoryVerdict } from "./agent-memory-verdict.js";

/**
 * The targets of the agent memory report (ADR-0726, "Agent memory performance") and whether a
 * window meets them. A target is judged only when the window has enough works or texts to judge
 * it; otherwise its verdict says why it is not judged, never `met` on no data. Pure.
 */

/**
 * The window whose repeated share is the baseline: the seven days before v0.105.3 was installed, the
 * last release that keeps no lesson of why a review sent work back (ADR-0885, ADR-0895).
 */
export const AGENT_MEMORY_BASELINE_WINDOW = {
  since: "2026-12-15T14:19:00.000Z",
  until: "2026-12-22T14:19:00.000Z",
} as const;

/** An agent given this many lesson texts should have used one. */
export const AGENT_MEMORY_TEXTS_THAT_SHOULD_BE_USED = 5;

/** The share of delivered lesson texts that should be used. */
export const AGENT_MEMORY_USED_TARGET = 0.25;

export interface AgentMemoryTargets extends AgentMemoryDeliveryTargets {
  /** At most half the rate on the same paths before their lessons, over at least the minimum works. */
  readonly withLesson: { readonly target: number | null; readonly verdict: AgentMemoryVerdict };
  /** At most half the repeated file share of the baseline window. */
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
 * `byReceiver` counts lesson texts by the agent whose session received them. A text in a session
 * that never acknowledged counts as delivered and not used: use is claimed only when an
 * acknowledgement names it (invariant 3). The delivery and store targets come from
 * `judgeAgentMemoryDeliveryTargets`.
 */
export function judgeAgentMemoryTargets(input: {
  readonly corrections: AgentMemoryCorrections;
  readonly baselineRepeated: AgentMemoryCorrections["repeated"];
  readonly byReceiver: Readonly<Record<string, KnowledgeUseCount>>;
  readonly since: string;
  readonly until: string;
  readonly deliveries: readonly AgentMemoryDeliveryMeasure[];
  readonly sizes: readonly AgentMemoryStoreSize[];
  readonly notices: number;
}): AgentMemoryTargets {
  const { withLesson, beforeLesson, repeated } = input.corrections;
  const lessonTarget = beforeLesson.share === null ? null : beforeLesson.share / 2;
  const baselineShare = input.baselineRepeated.fileShare;
  const repeatedShare = repeated.fileShare;
  const repeatedTarget = baselineShare === null ? null : baselineShare / 2;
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
    repeated: {
      share: repeatedShare,
      baselineShare,
      target: repeatedTarget,
      verdict:
        repeated.corrected < AGENT_MEMORY_REPORT_MINIMUM || repeatedShare === null
          ? "too_few"
          : input.baselineRepeated.corrected < AGENT_MEMORY_REPORT_MINIMUM ||
              repeatedTarget === null
            ? "no_baseline"
            : verdict(repeatedShare <= repeatedTarget),
    },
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
