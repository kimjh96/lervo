// ADR-0743, "Every rule records where it is enforced": the enforcement profile kept in an owner
// rule's `rule_profile` item beside its scope. Each point names what checks the rule and the
// breach it acts on; a rule no point checks is `none` with its reason, so a kept rule is told
// apart from an unchecked one.
import { knowledgeRuleCallDenial } from "./knowledge-rule-call-denials.js";
import { knowledgeRuleMoveDenial } from "./knowledge-rule-move-denials.js";
import type { KnowledgeRuleAction } from "./knowledge-rule-profile.js";
import { deliveredTokenContentHash } from "./knowledge-rule-told-parts.js";

/** Where a rule is checked (ADR-0743, the points table). */
export const KNOWLEDGE_RULE_ENFORCEMENT_POINTS = [
  "turn_words",
  "tool_call",
  "work_record",
  "review",
  "ci",
] as const;
export type KnowledgeRuleEnforcementPointKind = (typeof KNOWLEDGE_RULE_ENFORCEMENT_POINTS)[number];

/**
 * Why no point checks a rule. `permission`: the rule allows something, so nothing can break it.
 * `policy`: an operating choice with no agent action to check. `no_mechanism`: the rule can be
 * broken, and no point implements a check yet.
 */
export const KNOWLEDGE_RULE_UNENFORCED_REASONS = ["permission", "policy", "no_mechanism"] as const;
export type KnowledgeRuleUnenforcedReason = (typeof KNOWLEDGE_RULE_UNENFORCED_REASONS)[number];

export interface KnowledgeRuleEnforcementPoint {
  point: KnowledgeRuleEnforcementPointKind;
  /** What the point checks; for `ci`, the workflow job or test file that runs the check. */
  check: string;
}

export interface KnowledgeRuleEnforcement {
  /** The content hash of the rule text the profile was decided on. */
  basedOn: string;
  /**
   * What was told of that text when it was decided (`knowledgeRuleDeliveredToken`), when some of
   * its sentences did not hold; absent when all of them did.
   */
  decidedOn?: string;
  /** The points that check the rule; empty exactly when `none` names a reason. */
  points: KnowledgeRuleEnforcementPoint[];
  none: KnowledgeRuleUnenforcedReason | null;
  /**
   * Points the rule needs but no check implements yet, shown as `<point>: no_mechanism`, such as
   * `ci` for a product rule no test names.
   */
  noMechanism: KnowledgeRuleEnforcementPointKind[];
  by: "owner" | "lervo";
  /** The owner turn or derivation the profile rests on; empty for the owner's own decision. */
  evidenceRefs: string[];
  decidedAt: string;
}

/**
 * Whether Lervo decided `enforcement` on other sentences than `told` says hold now. One the owner
 * decided stands whatever a part of the rule does.
 */
export function decidedOnOtherSentences(
  enforcement: KnowledgeRuleEnforcement,
  told: string,
): boolean {
  return enforcement.by === "lervo" && (enforcement.decidedOn ?? enforcement.basedOn) !== told;
}

const CONTENT_HASH = /^sha256:[a-f0-9]{64}$/u;
const MAXIMUM_CHECK_CHARACTERS = 300;
const POINTS = new Set<string>(KNOWLEDGE_RULE_ENFORCEMENT_POINTS);
const REASONS = new Set<string>(KNOWLEDGE_RULE_UNENFORCED_REASONS);

const isPointKind = (value: unknown): value is KnowledgeRuleEnforcementPointKind =>
  typeof value === "string" && POINTS.has(value);

/**
 * Why `enforcement` is not a profile, or null when it is one. A point is named once, a `ci` point
 * names its check, and a profile either lists points or gives the reason it has none.
 */
export function knowledgeRuleEnforcementProblem(value: unknown): string | null {
  const enforcement = value as Partial<KnowledgeRuleEnforcement> | null;
  if (typeof enforcement !== "object" || enforcement === null) return "not an object";
  if (typeof enforcement.basedOn !== "string" || !CONTENT_HASH.test(enforcement.basedOn))
    return "basedOn is not a content hash";
  if (
    enforcement.decidedOn !== undefined &&
    (typeof enforcement.decidedOn !== "string" ||
      deliveredTokenContentHash(enforcement.decidedOn) !== enforcement.basedOn)
  )
    return "decidedOn is not told of the text in basedOn";
  if (!Array.isArray(enforcement.points)) return "points is not a list";
  const named = new Set<string>();
  for (const point of enforcement.points) {
    if (typeof point !== "object" || point === null || !isPointKind(point.point))
      return "a point is not one Lervo implements";
    if (named.has(point.point)) return `point ${point.point} is named twice`;
    named.add(point.point);
    if (typeof point.check !== "string" || point.check.length > MAXIMUM_CHECK_CHARACTERS)
      return `point ${point.point} has no readable check`;
    if (point.point === "ci" && point.check.trim() === "")
      return "a ci point names no workflow job or test file";
    if (point.point === "tool_call" && knowledgeRuleCallDenial(point.check) === "invalid")
      return `point tool_call names a denial Lervo does not implement: ${point.check}`;
    if (point.point === "work_record" && knowledgeRuleMoveDenial(point.check) === "invalid")
      return `point work_record names a denial Lervo does not implement: ${point.check}`;
  }
  if (enforcement.none !== null && !REASONS.has(enforcement.none as string))
    return "none is not a reason";
  if ((enforcement.points.length === 0) !== (enforcement.none !== null))
    return "a profile lists points or gives the reason it has none, not both or neither";
  if (!Array.isArray(enforcement.noMechanism) || !enforcement.noMechanism.every(isPointKind))
    return "noMechanism is not a list of points";
  if (enforcement.noMechanism.some((point) => named.has(point)))
    return "a point is both implemented and without a mechanism";
  if (enforcement.by !== "owner" && enforcement.by !== "lervo") return "by is not owner or lervo";
  if (
    !Array.isArray(enforcement.evidenceRefs) ||
    !enforcement.evidenceRefs.every((ref) => typeof ref === "string")
  )
    return "evidenceRefs is not a list";
  if (
    typeof enforcement.decidedAt !== "string" ||
    !Number.isFinite(Date.parse(enforcement.decidedAt))
  )
    return "decidedAt is not a time";
  return null;
}

/**
 * The points that can act on each action a rule's scope names (ADR-0852, "A profile covers its
 * rule's scope"), read from where each point looks in ADR-0743's table. `tool_call` sees every
 * action an agent takes through a command or a write. `review` and `ci` see a change: its edits,
 * commits, pull request, and a release, which ships through a reviewed release pull request.
 * `work_record` sees a `lervo work` move: a claim, a hand-over, a review's verdict. `turn_words`
 * sees what an agent says: a hand-over and a review are said in the turn.
 */
export const KNOWLEDGE_RULE_ACTION_POINTS: Readonly<
  Record<KnowledgeRuleAction, readonly KnowledgeRuleEnforcementPointKind[]>
> = {
  edit: ["tool_call", "review", "ci"],
  commit: ["tool_call", "review", "ci"],
  pull_request: ["tool_call", "review", "ci"],
  push: ["tool_call", "ci"],
  merge: ["tool_call", "ci"],
  release: ["tool_call", "review", "ci"],
  claim: ["tool_call", "work_record"],
  review: ["tool_call", "work_record", "turn_words"],
  assign: ["tool_call", "work_record", "turn_words"],
};

/**
 * The scope actions no point of `enforcement` acts on, in scope order. An action is covered by a
 * point that acts on it, or by one named in `noMechanism`, which shows the gap with its reason; a
 * `none` profile names its reason for every action. A rule with no profile covers nothing.
 */
export function knowledgeRuleUncoveredActions(
  actions: readonly KnowledgeRuleAction[],
  enforcement: KnowledgeRuleEnforcement | null | undefined,
): KnowledgeRuleAction[] {
  if (enforcement === null || enforcement === undefined) return [...actions];
  if (enforcement.none !== null) return [];
  const named = new Set<KnowledgeRuleEnforcementPointKind>([
    ...enforcement.points.map((point) => point.point),
    ...enforcement.noMechanism,
  ]);
  return actions.filter(
    (action) => !KNOWLEDGE_RULE_ACTION_POINTS[action].some((point) => named.has(point)),
  );
}

/**
 * Why a rule shows in `owner_rule_unenforced`, or null when a machine point checks it (ADR-0743,
 * "Rules no point checks are shown to the owner"). `no_profile`: nothing was decided for its
 * current text yet. `scope_uncovered`: an action its scope names has no point (ADR-0852).
 * `permission` and `policy` rules are listed in the daily report only.
 */
export function knowledgeRuleUnenforced(
  enforcement: KnowledgeRuleEnforcement | null | undefined,
  actions: readonly KnowledgeRuleAction[],
): "no_profile" | "no_mechanism" | "scope_uncovered" | "review_only" | null {
  if (enforcement === null || enforcement === undefined) return "no_profile";
  if (enforcement.none === "no_mechanism") return "no_mechanism";
  if (enforcement.none !== null) return null;
  if (knowledgeRuleUncoveredActions(actions, enforcement).length > 0) return "scope_uncovered";
  return enforcement.points.every((point) => point.point === "review") ? "review_only" : null;
}

/**
 * Whether a judge reads the agent's own words for the rule, whatever its scope names. Such a rule
 * can be broken by a sentence alone, so every session holds it in full from its start (ADR-1050).
 */
export function knowledgeRuleWordsJudged(
  enforcement: KnowledgeRuleEnforcement | null | undefined,
): boolean {
  return enforcement?.points.some(({ point }) => point === "turn_words") ?? false;
}

/**
 * Whether the turn judge receives the rule at `Stop` (ADR-0743, "The turn judge reads only the
 * rules it can see"): a rule with a `tool_call` point only in a turn whose tool calls or writes
 * delivered it, even when the judge reads that turn's words for it (`4506`); a rule with a
 * `turn_words` point and no `tool_call` point every turn; never otherwise. A rule with no profile
 * for its text is sent as before, so no rule leaves the judge until a profile says where else it
 * is checked.
 */
export function knowledgeRuleJudgedAtStop(
  enforcement: KnowledgeRuleEnforcement | null | undefined,
  deliveredByToolCall: boolean,
): boolean {
  if (enforcement === null || enforcement === undefined) return true;
  const points = new Set(enforcement.points.map((point) => point.point));
  if (points.has("tool_call")) return deliveredByToolCall;
  return points.has("turn_words");
}

/** One line per point, and the reason for a rule no point checks. */
export function knowledgeRuleEnforcementLines(enforcement: KnowledgeRuleEnforcement): string[] {
  if (enforcement.none !== null) return [`none (${enforcement.none})`];
  return [
    ...enforcement.points.map((point) =>
      point.check === "" ? point.point : `${point.point}: ${point.check}`,
    ),
    ...enforcement.noMechanism.map((point) => `${point}: no_mechanism`),
  ];
}
