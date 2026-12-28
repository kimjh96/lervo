// ADR-0743, the `review` and `work_record` points: the owner rule results a `lervo work` move leaves
// for the day's report. A reviewer's verdict names the rules it judged with `--rule-kept` and
// `--rule-violated`; a move a `work_record` denial let pass keeps the rules that name it. Each is
// recorded only once the move is written, so a move that is refused or changed meanwhile counts
// nothing, and a result that cannot be recorded is said, never dropped unseen.
import { sha256 } from "@lervo/repository-knowledge";
import {
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { WorkUsageError, type WorkValues } from "./work-command-arguments.js";
import {
  defaultWorkMoveRefusalPorts,
  type RuleCheckedMove,
  type WorkMoveAt,
  type WorkMoveRefusalPorts,
} from "./work-rule-move-refusal.js";

/** The results and notes a move gathers before it is written; cleared when it starts over. */
export interface RulePointsPending {
  readonly results: OwnerRulePointResult[];
  readonly notes: string[];
}

export const pendingRulePoints = (): RulePointsPending => ({ results: [], notes: [] });

export function clearRulePoints(pending: RulePointsPending): void {
  pending.results.length = 0;
  pending.notes.length = 0;
}

export function addCheckedMove(pending: RulePointsPending, checked: RuleCheckedMove): void {
  pending.results.push(...checked.results);
  if (checked.note !== null) pending.notes.push(checked.note);
}

const RULE_ID = /^rule_[0-9a-f]{24}$/u;

/** The verdict and the rules it names, as `lervo work done` gives them. */
export interface ReviewRuleVerdict {
  readonly verdict: "approve" | "problem" | null;
  readonly itemId: string;
  /** The commit the verdict is on, or null when it names none. */
  readonly commit: string | null;
}

/** The rule IDs a done names as kept and as violated, checked for form and for each other. */
export function namedRules(
  values: Pick<WorkValues, "rule-kept" | "rule-violated">,
  verdict: string | null,
) {
  const kept = [...new Set(values["rule-kept"] ?? [])];
  const violated = [...new Set(values["rule-violated"] ?? [])];
  if (kept.length + violated.length === 0) return null;
  if (verdict === null)
    throw new WorkUsageError("--rule-kept and --rule-violated go with --approve or --problem.");
  if (verdict === "approve" && violated.length > 0)
    throw new WorkUsageError(
      "An approval names no violated rule; send --problem with --rule-violated.",
    );
  if (![...kept, ...violated].every((id) => RULE_ID.test(id)))
    throw new WorkUsageError(
      "--rule-kept and --rule-violated take an owner rule ID such as rule_0123456789abcdef01234567.",
    );
  const both = kept.find((id) => violated.includes(id));
  if (both !== undefined) throw new WorkUsageError(`${both} is named both kept and violated.`);
  return { kept, violated };
}

/**
 * The `review` results of a verdict that names rules, checked before anything is written: each
 * rule must be in force with a `review` point. Rules that cannot be read refuse the verdict with
 * the reason, since Lervo cannot tell the rule has a review point (owner rule
 * `rule_71ba2fb394f82b0827829cd2`).
 */
export async function reviewRuleResults(
  at: WorkMoveAt,
  values: Pick<WorkValues, "rule-kept" | "rule-violated">,
  verdict: ReviewRuleVerdict,
  rules: WorkMoveRefusalPorts["rules"] = defaultWorkMoveRefusalPorts.rules,
): Promise<OwnerRulePointResult[]> {
  const named = namedRules(values, verdict.verdict);
  if (named === null) return [];
  const read = await rules(at.repositoryRoot).catch(() => null);
  if (read === null || read.unreadable.length > 0)
    throw new CommandFailure(
      "work_rule_unreadable",
      `Lervo could not read ${read === null ? "the owner rules" : `owner rules ${read.unreadable.join(", ")}`}, so it cannot tell that the rules the verdict names have a review point; no verdict was given.`,
    );
  const reviewed = new Map<string, string>();
  for (const rule of read.rules) {
    const point = rule.enforcement?.points.find((each) => each.point === "review");
    if (point !== undefined) reviewed.set(rule.ruleId, point.check);
  }
  const unknown = [...named.kept, ...named.violated].filter((id) => !reviewed.has(id));
  if (unknown.length > 0)
    throw new CommandFailure(
      "work_rule_not_reviewed",
      `${unknown.join(", ")} ${unknown.length === 1 ? "is not an owner rule" : "are not owner rules"} in force with a review point, so a verdict cannot count for ${unknown.length === 1 ? "it" : "them"}; no verdict was given. Read the points with \`lervo knowledge rules enforcement\`.`,
    );
  const result = (ruleId: string, outcome: "kept" | "violated"): OwnerRulePointResult => ({
    at: at.now.toISOString(),
    ruleId,
    point: "review",
    outcome,
    check: reviewed.get(ruleId)!,
    provider: at.caller.session.provider,
    sessionDigest: sha256(at.caller.session.providerSessionId),
    agentId: at.caller.agent.agentId,
    subject: `work:${verdict.itemId}@${verdict.commit ?? "none"}`,
  });
  return [
    ...named.kept.map((id) => result(id, "kept")),
    ...named.violated.map((id) => result(id, "violated")),
  ];
}

/**
 * Records what a written move gathered, and returns the line that tells what could not be: the
 * move stands either way, and the day's report then counts fewer results than happened.
 */
export async function recordRulePoints(
  root: string,
  pending: RulePointsPending,
  record: (root: string, entry: OwnerRulePointResult) => Promise<void> = recordOwnerRulePointResult,
): Promise<string> {
  let missed = 0;
  for (const entry of pending.results) await record(root, entry).catch(() => (missed += 1));
  const lines = [...pending.notes];
  if (missed > 0)
    lines.push(
      `Lervo could not record ${missed} owner rule ${missed === 1 ? "result" : "results"} of this move; the move stands, and the day's rule report does not count ${missed === 1 ? "it" : "them"}.`,
    );
  return lines.join("\n");
}
