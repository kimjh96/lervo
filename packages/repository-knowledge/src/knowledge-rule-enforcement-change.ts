// ADR-0743: what a new enforcement profile must say before it replaces the one a rule has. A
// stored profile stays readable as it was written; these checks hold only for a profile being
// written, so a `tool_call` or `work_record` point always names what it checks and a denial the
// rule had leaves only when the writer says it drops it (pli_df9187ad).
import { knowledgeRuleCallDenial } from "./knowledge-rule-call-denials.js";
import type {
  KnowledgeRuleEnforcement,
  KnowledgeRuleEnforcementPoint,
} from "./knowledge-rule-enforcement.js";
import { knowledgeRuleMoveDenial } from "./knowledge-rule-move-denials.js";

/** Whether the point's check names a denial Lervo runs: a call or a move it refuses. */
export function knowledgeRuleEnforcementDenies(point: KnowledgeRuleEnforcementPoint): boolean {
  const denial =
    point.point === "tool_call"
      ? knowledgeRuleCallDenial(point.check)
      : point.point === "work_record"
        ? knowledgeRuleMoveDenial(point.check)
        : null;
  return denial !== null && denial !== "invalid";
}

/**
 * Why `next` may not replace `previous`, or null when it may. A `tool_call` point names a denial
 * or what the turn judge reads where a call delivered the rule; a `work_record` point acts only
 * through a denial, so it names one. A denial `previous` holds and `next` does not is dropped only
 * when `dropDenials` says so; a profile written without one never loses it by leaving it out.
 */
export function knowledgeRuleEnforcementChangeProblem(
  previous: KnowledgeRuleEnforcement | undefined,
  next: KnowledgeRuleEnforcement,
  dropDenials: boolean,
): string | null {
  for (const point of next.points) {
    if (point.point === "tool_call" && point.check.trim() === "")
      return "point tool_call names no check: name a denial such as `deny github_review`, or what the turn judge reads in a turn a call delivered the rule";
    if (point.point === "work_record" && !knowledgeRuleEnforcementDenies(point))
      return "point work_record names no denial, and refuses no move without one: name one such as `deny codex_implementation`";
  }
  if (dropDenials || previous === undefined) return null;
  const kept = new Set(next.points.map((point) => `${point.point}=${point.check}`));
  const dropped = previous.points.filter(
    (point) => knowledgeRuleEnforcementDenies(point) && !kept.has(`${point.point}=${point.check}`),
  );
  return dropped.length === 0
    ? null
    : `it leaves out ${dropped.map((point) => `${point.point}: ${point.check}`).join(", ")}, which the rule's profile denies now; name it again, or drop it on purpose`;
}
