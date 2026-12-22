// ADR-0743, "A daily report per rule": what each enforcement point of a rule recorded on the day.
// `turn_words` is counted by the turn judge; every other point by the point result record: the
// calls and moves a denial refused, the moves a `work_record` denial let pass, the verdicts that
// name the rule, and the CI jobs a `ci` point names. A point whose results Lervo does not record,
// or could not read, says so, never a count it did not see.
import {
  knowledgeRuleCallDenial,
  knowledgeRuleMoveDenial,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPointKind,
} from "@lervo/repository-knowledge";

import { ownerRuleCiJobReferences, type OwnerRuleCiRead } from "./owner-rule-ci-results.js";
import type { OwnerRulePointOutcome, OwnerRulePointResult } from "./owner-rule-point-results.js";

export interface OwnerRuleDayReportPoint {
  point: KnowledgeRuleEnforcementPointKind;
  check: string;
  /** Whether the row's `turnJudge` counts are this point's: true for `turn_words` only. */
  counted: boolean;
  /**
   * The calls a `tool_call` denial, or the moves a `work_record` denial, refused that day; null
   * when the day's point result record could not be read, and absent when the point is not a
   * denial or in a report written before it.
   */
  refused?: number | null;
  /**
   * The results that kept the rule: moves a `work_record` denial let pass, approvals and problem
   * verdicts that name it as kept, CI jobs that succeeded. Null when they could not be read;
   * absent where the point records none or in a report written before it.
   */
  kept?: number | null;
  /** Problem verdicts that name the rule as violated, or CI jobs that failed; as `kept`. */
  violated?: number | null;
  /** Verdicts that found nothing in the change the rule speaks of; `review` only, as `kept`. */
  untouched?: number | null;
  /** Verdicts whose reviewer could not tell; `review` only, as `kept`, and never one of them. */
  unknown?: number | null;
  note: string | null;
}

const NOTES = {
  toolCall: "delivers the rule at the call; no call is refused",
  workRecord: "names no move denial; no move is checked",
  ciUnnamed: "names no workflow job, so Lervo reads no result for it",
};

/** The day's point results and the day's CI read, as the report was given them. */
export interface OwnerRuleDayPointInput {
  results: readonly OwnerRulePointResult[] | "unreadable";
  /** Absent when the report was read on demand rather than written by the resident. */
  ci: OwnerRuleCiRead | undefined;
}

function count(
  results: readonly OwnerRulePointResult[],
  ruleId: string,
  point: KnowledgeRuleEnforcementPointKind,
  check: string,
  outcome: OwnerRulePointOutcome,
): number {
  return results.filter(
    (result) =>
      result.ruleId === ruleId &&
      result.point === point &&
      result.check === check &&
      result.outcome === outcome,
  ).length;
}

/**
 * The `ci` point's row: its jobs' counts, unless the day's CI jobs were not read or a job it names
 * is one the repository's workflows no longer run, whose results were never read.
 */
function ciPoint(
  ruleId: string,
  check: string,
  results: readonly OwnerRulePointResult[],
  ci: OwnerRuleCiRead | undefined,
): OwnerRuleDayReportPoint {
  const base = { point: "ci" as const, check, counted: false };
  const references = ownerRuleCiJobReferences(check);
  if (references.length === 0) return { ...base, note: NOTES.ciUnnamed };
  if (ci?.status === "unreadable")
    return { ...base, kept: null, violated: null, note: `CI jobs not read: ${ci.reason}` };
  // A part counted is no count either: one job gone leaves the whole point unread.
  const gone = references.filter((reference) => ci?.unresolved.includes(reference) === true);
  if (gone.length > 0)
    return {
      ...base,
      kept: null,
      violated: null,
      note: `CI jobs not read: the repository's workflows no longer run ${gone.join(", ")}`,
    };
  const kept = count(results, ruleId, "ci", check, "kept");
  const violated = count(results, ruleId, "ci", check, "violated");
  const note =
    ci === undefined ? "CI jobs are read when the resident writes the day's report" : null;
  return { ...base, kept, violated, note };
}

export function ownerRuleDayReportPoints(
  ruleId: string,
  enforcement: KnowledgeRuleEnforcement,
  input: OwnerRuleDayPointInput,
): OwnerRuleDayReportPoint[] {
  const { results } = input;
  return enforcement.points.map(({ point, check }): OwnerRuleDayReportPoint => {
    if (point === "turn_words") return { point, check, counted: true, note: null };
    const denial =
      point === "tool_call"
        ? knowledgeRuleCallDenial(check)
        : point === "work_record"
          ? knowledgeRuleMoveDenial(check)
          : null;
    const denies = denial !== null && denial !== "invalid";
    if (point === "tool_call" && !denies)
      return { point, check, counted: false, note: NOTES.toolCall };
    if (point === "work_record" && !denies)
      return { point, check, counted: false, note: NOTES.workRecord };
    if (results === "unreadable") {
      const unread =
        point === "tool_call"
          ? { refused: null }
          : point === "work_record"
            ? { refused: null, kept: null }
            : point === "review"
              ? { kept: null, violated: null, untouched: null, unknown: null }
              : { kept: null, violated: null };
      return { point, check, counted: false, ...unread, note: "results could not be read" };
    }
    const of = (outcome: OwnerRulePointOutcome) => count(results, ruleId, point, check, outcome);
    switch (point) {
      case "tool_call":
        return {
          point,
          check,
          counted: false,
          refused: of("refused"),
          note: "allowed calls are not counted",
        };
      case "work_record":
        return {
          point,
          check,
          counted: false,
          refused: of("refused"),
          kept: of("kept"),
          note: null,
        };
      case "review":
        return {
          point,
          check,
          counted: false,
          kept: of("kept"),
          violated: of("violated"),
          untouched: of("untouched"),
          unknown: of("unknown"),
          note: "counts the verdicts that name the rule",
        };
      case "ci":
        return ciPoint(ruleId, check, results, input.ci);
    }
  });
}
