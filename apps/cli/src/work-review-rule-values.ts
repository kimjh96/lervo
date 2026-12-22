// ADR-0743 and ADR-0888: the owner rules a `lervo work done` verdict names, read from its options
// and checked for form before any rule or Git is read: `--rule-kept <rule-id>=<path>:<line>`,
// `--rule-violated <rule-id>[=<path>:<line>]`, and `--rule-untouched <rule-id>`.
import {
  OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS,
  type OwnerRulePointOutcome,
} from "@lervo/repository-knowledge-runtime";

import { WorkUsageError, type WorkValues } from "./work-command-arguments.js";

const RULE_ID = /^rule_[0-9a-f]{24}$/u;
const EVIDENCE = /^(.+):([1-9]\d{0,8})$/u;

export type ReviewRuleValues = Pick<WorkValues, "rule-kept" | "rule-violated" | "rule-untouched">;

/** The line of a changed file that a verdict on a rule rests on. */
export interface RuleEvidence {
  readonly path: string;
  readonly line: number;
}

export interface JudgedRule {
  readonly ruleId: string;
  readonly outcome: Exclude<OwnerRulePointOutcome, "refused">;
  readonly evidence: RuleEvidence | null;
}

export const evidenceText = ({ path, line }: RuleEvidence) => `${path}:${line}`;

function judged(value: string, outcome: JudgedRule["outcome"]): JudgedRule {
  const at = value.indexOf("=");
  const ruleId = at === -1 ? value : value.slice(0, at);
  if (!RULE_ID.test(ruleId))
    throw new WorkUsageError(
      "--rule-kept, --rule-violated, and --rule-untouched take an owner rule ID such as rule_0123456789abcdef01234567.",
    );
  if (at === -1) return { ruleId, outcome, evidence: null };
  if (outcome === "untouched")
    throw new WorkUsageError("--rule-untouched takes a rule ID alone; no line shows it.");
  const named = EVIDENCE.exec(value.slice(at + 1));
  if (named === null || value.length - at - 1 > OWNER_RULE_EVIDENCE_MAXIMUM_CHARACTERS)
    throw new WorkUsageError(
      `The evidence for ${ruleId} is a changed file and a line, as ${ruleId}=<path>:<line>.`,
    );
  return { ruleId, outcome, evidence: { path: named[1]!, line: Number(named[2]) } };
}

/** The rules the verdict names, each once: kept, then violated, then untouched. */
export function judgedRules(
  values: ReviewRuleValues,
  verdict: "approve" | "problem" | null,
  commit: string | null,
): JudgedRule[] {
  const of = (outcome: JudgedRule["outcome"], given: readonly string[] | undefined) =>
    [...new Set(given ?? [])].map((value) => judged(value, outcome));
  const rules = [
    ...of("kept", values["rule-kept"]),
    ...of("violated", values["rule-violated"]),
    ...of("untouched", values["rule-untouched"]),
  ];
  if (rules.length === 0) return rules;
  if (verdict === null)
    throw new WorkUsageError(
      "--rule-kept, --rule-violated, and --rule-untouched go with --approve or --problem.",
    );
  if (verdict === "approve" && rules.some(({ outcome }) => outcome === "violated"))
    throw new WorkUsageError(
      "An approval names no violated rule; send --problem with --rule-violated.",
    );
  const ids = rules.map(({ ruleId }) => ruleId);
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice !== undefined)
    throw new WorkUsageError(`${twice} is judged more than once; give each rule one verdict.`);
  if (commit === null && rules.some(({ evidence }) => evidence !== null))
    throw new WorkUsageError("Evidence is a line at a commit; name it with --commit.");
  const bare = rules.find(({ outcome, evidence }) => outcome === "kept" && evidence === null);
  if (verdict === "approve" && commit !== null && bare !== undefined)
    throw new WorkUsageError(
      `An approval shows where the change keeps a rule: --rule-kept ${bare.ruleId}=<path>:<line>, or --rule-untouched ${bare.ruleId} when nothing in the change is its subject.`,
    );
  return rules;
}
