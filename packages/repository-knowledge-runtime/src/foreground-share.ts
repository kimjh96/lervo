/**
 * ADR-0675: a background provider call was not started because a foreground turn runs and another
 * background call is in flight, or the open share goes to another class (ADR-0755). Nothing was
 * spent; it never affects owner eligibility.
 */
export const KNOWLEDGE_FOREGROUND_YIELD = "knowledge_foreground_yield";

/**
 * How the host admitted a background provider call: `idle` when no foreground turn ran, under the
 * two-call limit; `foreground_share` when one ran, as the one background call at a time the share
 * allows, in its class order (ADR-0675, ADR-0755, ADR-0810); and `owner_rule_placement` when one
 * ran and the call places the scope of an owner rule text an applied statement marked, or the
 * enforcement profile of a text no derivation has run on, outside the class order but one call at
 * a time (ADR-0733, ADR-0769); and
 * `owner_rule_turn_rejudge` when one ran and the call judges a turn its `Stop` left unchecked,
 * on the same terms (ADR-0745); and `owner_rule_cross_check` when one ran and the call
 * cross-checks the owner rule an owner-turn assessment planned, on the same terms (ADR-0755); and
 * `owner_turn_assessment` when one ran and the call assesses a queued owner turn, on the same
 * terms, bounded by capture's own budgets (ADR-0787).
 */
export type KnowledgeProviderAdmissionMode =
  | "idle"
  | "foreground_share"
  | "owner_rule_placement"
  | "owner_rule_turn_rejudge"
  | "owner_rule_cross_check"
  | "owner_turn_assessment";

/** Purposes a running turn admits outside the share's class order, one call at a time. */
export const OUTSIDE_SHARE_PURPOSES = [
  /**
   * The scope of an owner rule text an applied statement marked and no derivation has decided
   * (ADR-0733), or the enforcement profile of a text no derivation has run on (ADR-0769). The
   * caller bounds it to two calls per text, and one more for each stop that cuts a call of the
   * enforcement profile (ADR-1155).
   */
  "owner_rule_placement",
  /** One turn's judgment and its checks are several calls made one at a time (ADR-0745). */
  "owner_rule_turn_rejudge",
  /**
   * The rule settles in the cycle that assessed it instead of waiting for a second share behind
   * which every later owner turn queues (ADR-0755). Each assessment gets at most one.
   */
  "owner_rule_cross_check",
  /**
   * The one share, split between every repository and every class, gave owner turns fewer calls than
   * they arrive. Capture's budgets bound it: four a cycle, twelve an hour, sixty a day (ADR-0787).
   */
  "owner_turn_assessment",
] as const;

export type OutsideSharePurpose = (typeof OUTSIDE_SHARE_PURPOSES)[number];

export function isOutsideSharePurpose(purpose: string | undefined): purpose is OutsideSharePurpose {
  return (OUTSIDE_SHARE_PURPOSES as readonly string[]).includes(purpose ?? "");
}

/**
 * The work that runs beside full cycles: the check of agents' memory against the owner rules
 * (ADR-0973), the comparison of decision records (ADR-1065), and the judgment of memory whose
 * ground moved (ADR-1071). Its calls only fill gaps: admission
 * grants one while no other background call runs, and no cycle's or turn's call counts it.
 */
export const AGENT_MEMORY_CANON_PURPOSE = "agent_memory_canon";
export const DECISION_COMPARISON_PURPOSE = "decision_comparison";
export const AGENT_MEMORY_GROUND_PURPOSE = "agent_memory_ground";
const BESIDE_CYCLES_PURPOSES = [
  AGENT_MEMORY_CANON_PURPOSE,
  DECISION_COMPARISON_PURPOSE,
  AGENT_MEMORY_GROUND_PURPOSE,
] as const;

export type BesideCyclesPurpose = (typeof BESIDE_CYCLES_PURPOSES)[number];

export function isBesideCyclesPurpose(
  purpose: string | null | undefined,
): purpose is BesideCyclesPurpose {
  return (BESIDE_CYCLES_PURPOSES as readonly string[]).includes(purpose ?? "");
}

/** The calls that may place one owner rule text outside the share: a proposal and its check. */
export const OWNER_RULE_PLACEMENT_CALLS = 2;

/**
 * Whether host admission would hold a background call now: the provider is paused, the host is
 * full, or a foreground turn runs and another call is in flight. Stage dependencies and change
 * review ask this before they try, so they wait instead of failing again.
 */
export function providerAdmissionHolds(
  state: { paused: boolean; activeCalls: number },
  liveWorkPending: boolean,
): boolean {
  if (state.paused || state.activeCalls >= 2) return true;
  return liveWorkPending && state.activeCalls >= 1;
}
