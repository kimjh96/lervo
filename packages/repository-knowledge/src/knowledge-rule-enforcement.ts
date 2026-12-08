// ADR-0743, "Every rule records where it is enforced": the enforcement profile kept in an owner
// rule's `rule_profile` item beside its scope. Each point names what checks the rule and the
// breach it acts on; a rule no point checks is `none` with its reason, so a kept rule is told
// apart from an unchecked one.
import { knowledgeRuleCallDenial } from "./knowledge-rule-call-denials.js";
import { knowledgeRuleMoveDenial } from "./knowledge-rule-move-denials.js";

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
 * Why a rule shows in `owner_rule_unenforced`, or null when a machine point checks it (ADR-0743,
 * "Rules no point checks are shown to the owner"). `no_profile`: nothing was decided for its
 * current text yet. `permission` and `policy` rules are listed in the daily report only.
 */
export function knowledgeRuleUnenforced(
  enforcement: KnowledgeRuleEnforcement | null | undefined,
): "no_profile" | "no_mechanism" | "review_only" | null {
  if (enforcement === null || enforcement === undefined) return "no_profile";
  if (enforcement.none === "no_mechanism") return "no_mechanism";
  if (enforcement.none !== null) return null;
  return enforcement.points.every((point) => point.point === "review") ? "review_only" : null;
}

/**
 * Whether the turn judge receives the rule at `Stop` (ADR-0743, "The turn judge reads only the
 * rules it can see"): a rule with a `tool_call` point only in a turn whose tool calls or writes
 * delivered it, even when the judge reads that turn's words for it (`4506`); a rule with a
 * `turn_words` point and no `tool_call` point every turn; never otherwise. A rule with no profile
 * for its text is sent as before, so no rule leaves the judge until a profile says where else it
 * is checked. ADR-0798: a rule whose only `tool_call` checks are GitHub denials and that has no
 * `turn_words` point is never sent, since the denial refuses each call it cannot read and so
 * leaves the judge nothing to see.
 */
export function knowledgeRuleJudgedAtStop(
  enforcement: KnowledgeRuleEnforcement | null | undefined,
  deliveredByToolCall: boolean,
): boolean {
  if (enforcement === null || enforcement === undefined) return true;
  const points = new Set(enforcement.points.map((point) => point.point));
  if (points.has("tool_call"))
    return deliveredByToolCall && (points.has("turn_words") || !refusedWhole(enforcement));
  return points.has("turn_words");
}

/** Whether every `tool_call` check of the rule is a denial that refuses what it cannot read. */
function refusedWhole(enforcement: KnowledgeRuleEnforcement): boolean {
  return enforcement.points
    .filter((point) => point.point === "tool_call")
    .every((point) => {
      const denial = knowledgeRuleCallDenial(point.check);
      return denial !== null && denial !== "invalid" && denial.name !== "path";
    });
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
