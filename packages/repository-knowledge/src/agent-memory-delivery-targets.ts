import {
  AGENT_MEMORY_START_SHARE,
  AGENT_MEMORY_WRITTEN_CHARACTERS,
} from "./agent-memory-delivery.js";
import {
  AGENT_MEMORY_REPORT_MINIMUM,
  agentMemoryVerdict as verdict,
  type AgentMemoryVerdict,
} from "./agent-memory-verdict.js";
import { KNOWLEDGE_ACTION_CHARACTERS } from "./knowledge-delivery-selection.js";

/**
 * The delivery and store targets of the agent memory report (ADR-0726, "Agent memory performance"):
 * delivery size, memory selection cost, store size over time, and flatness. Like the correction
 * targets, each is judged only on enough samples, and a single delivery over its budget is a miss
 * however few there are. Weeks count from the window's start, which the report takes as install.
 * Pure.
 */

/**
 * The memory budget of each delivery the hooks give: the start share, a look at written
 * files, which a record does not tell from another tool call, and the action budget.
 */
export const AGENT_MEMORY_DELIVERY_BUDGETS = {
  session_start: AGENT_MEMORY_START_SHARE,
  tool_call: AGENT_MEMORY_WRITTEN_CHARACTERS,
  prompt: KNOWLEDGE_ACTION_CHARACTERS,
} as const;

/** Memory selection's p95 target per hook, wall and CPU alike, in microseconds. */
export const AGENT_MEMORY_SELECTION_P95_MICROSECONDS = 20_000;

/** Week 4's net store growth may be at most this share of week 1's. */
export const AGENT_MEMORY_WEEK_FOUR_GROWTH_SHARE = 0.25;

/** Week 4's p95 may be at most this much above week 1's. */
export const AGENT_MEMORY_FLATNESS = 0.1;

/** The weeks a store or flatness verdict needs. */
export const AGENT_MEMORY_JUDGED_WEEKS = 4;

const WEEK_MS = 7 * 86_400_000;

/** One `knowledge.delivery.recorded` event as the delivery measures read it. */
export interface AgentMemoryDeliveryMeasure {
  readonly trigger: string;
  /** The hook that recorded it: its session and turn digests, which every delivery of it shares. */
  readonly hook: string;
  readonly occurredAt: string;
  /** Characters of its memory block; null for a delivery that carried no memory or no measure. */
  readonly memoryCharacters: number | null;
  /** A tool hook's memory selection time, on its first recorded delivery; null when not timed. */
  readonly memorySelection: {
    readonly wallMicroseconds: number;
    readonly cpuMicroseconds: number;
  } | null;
}

/** Live agent memory at one instant: per agent, and in total. */
export interface AgentMemoryStoreSize {
  readonly at: string;
  readonly entries: number;
  readonly bytes: number;
  readonly byAgent: Readonly<Record<string, { readonly entries: number; readonly bytes: number }>>;
}

export interface AgentMemoryDeliveryTargets {
  /** Every delivery within its trigger's memory budget. */
  readonly size: {
    readonly triggers: readonly {
      readonly trigger: keyof typeof AGENT_MEMORY_DELIVERY_BUDGETS;
      readonly budget: number;
      readonly deliveries: number;
      readonly over: number;
      readonly max: number | null;
      readonly p95: number | null;
    }[];
    readonly deliveries: number;
    readonly over: number;
    readonly verdict: AgentMemoryVerdict;
  };
  /** Memory selection per hook, summed over its deliveries, at most the target at p95. */
  readonly cost: {
    readonly hooks: number;
    readonly wallP95: number | null;
    readonly cpuP95: number | null;
    readonly verdict: AgentMemoryVerdict;
  };
  /** Net weekly growth of live memory, and the growth notices told in the window. */
  readonly store: {
    readonly weeks: readonly {
      readonly since: string;
      readonly until: string;
      readonly entries: number;
      readonly bytes: number;
      readonly growthEntries: number;
      readonly growthBytes: number;
      readonly byAgent: AgentMemoryStoreSize["byAgent"];
    }[];
    /** The most week 4 may grow, in bytes: a quarter of week 1's growth, or none if it shrank. */
    readonly target: number | null;
    readonly notices: number;
    readonly verdict: AgentMemoryVerdict;
  };
  /** Week 4's p95 against week 1's, for size, wall, and CPU. */
  readonly flatness: {
    readonly measures: readonly {
      readonly measure: "characters" | "wall" | "cpu";
      readonly week1: { readonly samples: number; readonly p95: number | null };
      readonly week4: { readonly samples: number; readonly p95: number | null };
      readonly verdict: AgentMemoryVerdict;
    }[];
    readonly verdict: AgentMemoryVerdict;
  };
}

/** The nearest-rank p95, or null for no samples. */
export function percentile95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}

const budgeted = (trigger: string): trigger is keyof typeof AGENT_MEMORY_DELIVERY_BUDGETS =>
  Object.hasOwn(AGENT_MEMORY_DELIVERY_BUDGETS, trigger);

/** Each timed hook's selection time, summed over its deliveries, at its first delivery's time. */
function timedHooks(deliveries: readonly AgentMemoryDeliveryMeasure[]) {
  const hooks = new Map<string, { at: string; wall: number; cpu: number }>();
  for (const delivery of deliveries) {
    if (delivery.memorySelection === null) continue;
    const hook = hooks.get(delivery.hook) ?? { at: delivery.occurredAt, wall: 0, cpu: 0 };
    hook.at = hook.at < delivery.occurredAt ? hook.at : delivery.occurredAt;
    hook.wall += delivery.memorySelection.wallMicroseconds;
    hook.cpu += delivery.memorySelection.cpuMicroseconds;
    hooks.set(delivery.hook, hook);
  }
  return [...hooks.values()];
}

/** The instants the weeks from `since` end at, up to `until`: full weeks only. */
export function agentMemoryWeekEnds(since: string, until: string): string[] {
  const ends: string[] = [];
  for (let end = Date.parse(since) + WEEK_MS; end <= Date.parse(until); end += WEEK_MS)
    ends.push(new Date(end).toISOString());
  return ends;
}

function judgeSize(deliveries: readonly AgentMemoryDeliveryMeasure[]) {
  const sized = deliveries.filter(
    (delivery): delivery is AgentMemoryDeliveryMeasure & { memoryCharacters: number } =>
      delivery.memoryCharacters !== null && budgeted(delivery.trigger),
  );
  const triggers = Object.entries(AGENT_MEMORY_DELIVERY_BUDGETS).map(([trigger, budget]) => {
    const characters = sized
      .filter((delivery) => delivery.trigger === trigger)
      .map((delivery) => delivery.memoryCharacters);
    return {
      trigger: trigger as keyof typeof AGENT_MEMORY_DELIVERY_BUDGETS,
      budget,
      deliveries: characters.length,
      over: characters.filter((count) => count > budget).length,
      max: characters.length === 0 ? null : Math.max(...characters),
      p95: percentile95(characters),
    };
  });
  const over = triggers.reduce((sum, trigger) => sum + trigger.over, 0);
  return {
    triggers,
    deliveries: sized.length,
    over,
    // One delivery over its budget is a miss however few there are; within budget needs samples.
    verdict:
      over > 0
        ? ("missed" as const)
        : sized.length < AGENT_MEMORY_REPORT_MINIMUM
          ? ("too_few" as const)
          : ("met" as const),
  };
}

function judgeCost(deliveries: readonly AgentMemoryDeliveryMeasure[]) {
  const hooks = timedHooks(deliveries);
  const wallP95 = percentile95(hooks.map((hook) => hook.wall));
  const cpuP95 = percentile95(hooks.map((hook) => hook.cpu));
  return {
    hooks: hooks.length,
    wallP95,
    cpuP95,
    verdict:
      hooks.length < AGENT_MEMORY_REPORT_MINIMUM || wallP95 === null || cpuP95 === null
        ? ("too_few" as const)
        : verdict(
            wallP95 <= AGENT_MEMORY_SELECTION_P95_MICROSECONDS &&
              cpuP95 <= AGENT_MEMORY_SELECTION_P95_MICROSECONDS,
          ),
  };
}

/** `sizes` holds the store at the window's start and at each full week's end, oldest first. */
function judgeStore(sizes: readonly AgentMemoryStoreSize[], notices: number) {
  const weeks = sizes.slice(1).map((size, at) => {
    const before = sizes[at]!;
    return {
      since: before.at,
      until: size.at,
      entries: size.entries,
      bytes: size.bytes,
      growthEntries: size.entries - before.entries,
      growthBytes: size.bytes - before.bytes,
      byAgent: size.byAgent,
    };
  });
  const first = weeks[0];
  const fourth = weeks[AGENT_MEMORY_JUDGED_WEEKS - 1];
  const target =
    first === undefined
      ? null
      : Math.max(0, first.growthBytes) * AGENT_MEMORY_WEEK_FOUR_GROWTH_SHARE;
  return {
    weeks,
    target,
    notices,
    // A growth notice is a miss on its own: it says an agent grew four weeks in a row.
    verdict:
      notices > 0
        ? ("missed" as const)
        : fourth === undefined || target === null
          ? ("too_few" as const)
          : verdict(fourth.growthBytes <= target),
  };
}

function judgeFlatness(
  deliveries: readonly AgentMemoryDeliveryMeasure[],
  since: string,
  until: string,
) {
  const start = Date.parse(since);
  const complete = Date.parse(until) >= start + AGENT_MEMORY_JUDGED_WEEKS * WEEK_MS;
  const inWeek = (at: string, week: number) => {
    const time = Date.parse(at);
    return time >= start + (week - 1) * WEEK_MS && time < start + week * WEEK_MS;
  };
  const hooks = timedHooks(deliveries);
  const samples = {
    characters: (week: number) =>
      deliveries
        .filter(
          (delivery) => delivery.memoryCharacters !== null && inWeek(delivery.occurredAt, week),
        )
        .map((delivery) => delivery.memoryCharacters!),
    wall: (week: number) => hooks.filter((hook) => inWeek(hook.at, week)).map((hook) => hook.wall),
    cpu: (week: number) => hooks.filter((hook) => inWeek(hook.at, week)).map((hook) => hook.cpu),
  };
  const measures = (["characters", "wall", "cpu"] as const).map((measure) => {
    const one = samples[measure](1);
    const four = samples[measure](AGENT_MEMORY_JUDGED_WEEKS);
    const week1 = { samples: one.length, p95: percentile95(one) };
    const week4 = { samples: four.length, p95: percentile95(four) };
    return {
      measure,
      week1,
      week4,
      verdict:
        !complete ||
        week1.samples < AGENT_MEMORY_REPORT_MINIMUM ||
        week4.samples < AGENT_MEMORY_REPORT_MINIMUM ||
        week1.p95 === null ||
        week4.p95 === null
          ? ("too_few" as const)
          : verdict(week4.p95 <= week1.p95 * (1 + AGENT_MEMORY_FLATNESS)),
    };
  });
  return {
    measures,
    verdict: measures.some((measure) => measure.verdict === "missed")
      ? ("missed" as const)
      : measures.every((measure) => measure.verdict === "met")
        ? ("met" as const)
        : ("too_few" as const),
  };
}

/**
 * `deliveries` are the window's delivery events; `sizes` the store at the window's start and each
 * full week's end (`agentMemoryWeekEnds`); `notices` the growth notices told in the window.
 */
export function judgeAgentMemoryDeliveryTargets(input: {
  readonly since: string;
  readonly until: string;
  readonly deliveries: readonly AgentMemoryDeliveryMeasure[];
  readonly sizes: readonly AgentMemoryStoreSize[];
  readonly notices: number;
}): AgentMemoryDeliveryTargets {
  return {
    size: judgeSize(input.deliveries),
    cost: judgeCost(input.deliveries),
    store: judgeStore(input.sizes, input.notices),
    flatness: judgeFlatness(input.deliveries, input.since, input.until),
  };
}
