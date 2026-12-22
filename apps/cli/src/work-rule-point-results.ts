// ADR-0743, the `review` and `work_record` points: the owner rule results a `lervo work` move leaves
// for the day's report. A reviewer's verdict names the rules it judged, and an approval must judge
// each one its change reaches (ADR-0890); a move a `work_record` denial let pass keeps the rules
// that name it. Each is recorded only once the move is written, so a move that is refused or
// changed meanwhile counts nothing, and a result that cannot be recorded is said, never dropped
// unseen.
import {
  knowledgeRuleReviewPoints,
  knowledgeRulesReviewReaches,
  sha256,
  type KnowledgeRuleReviewPoint,
  type KnowledgeRuleReviewRule,
} from "@lervo/repository-knowledge";
import {
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { changedFileLines, readReviewedChange, type ReviewedChange } from "./work-review-change.js";
import {
  evidenceText,
  judgedRules,
  type JudgedRule,
  type ReviewRuleValues,
} from "./work-review-rule-values.js";
import { reviewSubject } from "./work-review-rule-words.js";
import {
  ownerRulesInForce,
  type RuleCheckedMove,
  type WorkMoveAt,
} from "./work-rule-move-refusal.js";
import { GitRunError } from "./workspace-base-git.js";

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

/** The verdict and the rules it names, as `lervo work done` gives them. */
export interface ReviewRuleVerdict {
  readonly verdict: "approve" | "problem" | null;
  readonly itemId: string;
  /** The commit the verdict is on, or null when it names none. */
  readonly commit: string | null;
}

/** What a verdict's rules are checked against, replaceable in tests. */
export interface ReviewRulePorts {
  /** The rules in force, and the IDs of those that could not be read; throws when none can be. */
  rules(
    root: string,
  ): Promise<{ rules: readonly KnowledgeRuleReviewRule[]; unreadable: readonly string[] }>;
  change(root: string, commit: string): Promise<ReviewedChange>;
  lines(root: string, change: ReviewedChange, path: string): Promise<number>;
}

const defaultReviewRulePorts: ReviewRulePorts = {
  rules: ownerRulesInForce,
  change: readReviewedChange,
  lines: changedFileLines,
};

/** The review points in force; refused when a rule does not read, since it may have one. */
async function readReviewPoints(
  root: string,
  ports: ReviewRulePorts,
): Promise<KnowledgeRuleReviewPoint[]> {
  const read = await ports.rules(root).catch(() => null);
  if (read === null || read.unreadable.length > 0)
    throw new CommandFailure(
      "work_rule_unreadable",
      `Lervo could not read ${read === null ? "the owner rules" : `owner rules ${read.unreadable.join(", ")}`}, so it cannot tell which rules the verdict must judge; no verdict was given.`,
    );
  return knowledgeRuleReviewPoints(read.rules);
}

function refuseUnreviewed(
  judged: readonly JudgedRule[],
  points: readonly KnowledgeRuleReviewPoint[],
): void {
  const reviewed = new Set(points.map(({ ruleId }) => ruleId));
  const unknown = judged.map(({ ruleId }) => ruleId).filter((id) => !reviewed.has(id));
  if (unknown.length > 0)
    throw new CommandFailure(
      "work_rule_not_reviewed",
      `${unknown.join(", ")} ${unknown.length === 1 ? "is not an owner rule" : "are not owner rules"} in force with a review point, so a verdict cannot count for ${unknown.length === 1 ? "it" : "them"}; no verdict was given. Read the points with \`lervo knowledge rules enforcement\`.`,
    );
}

/** Refuses an approval that leaves a rule the change reaches unjudged, naming each to judge. */
function refuseUnjudged(
  judged: readonly JudgedRule[],
  points: readonly KnowledgeRuleReviewPoint[],
  change: ReviewedChange,
): void {
  const named = new Set(judged.map(({ ruleId }) => ruleId));
  const left = knowledgeRulesReviewReaches(points, [...change.paths]).filter(
    ({ ruleId }) => !named.has(ruleId),
  );
  if (left.length === 0) return;
  const lines = left.map(
    ({ ruleId, title, check }) =>
      `- ${ruleId}${title === null ? "" : ` "${title}"`}${check === "" ? "" : `: ${check}`}`,
  );
  throw new CommandFailure(
    "work_rules_unjudged",
    [
      `The change (${change.paths.size} ${change.paths.size === 1 ? "file" : "files"} since ${change.base}) reaches ${left.length} owner ${left.length === 1 ? "rule" : "rules"} this approval does not judge; no verdict was given.`,
      ...lines,
      "Read a rule with `lervo knowledge rules show <rule-id>`. Judge each with --rule-kept <rule-id>=<path>:<line>, --rule-untouched <rule-id>, or --rule-unknown <rule-id>=<why>, or send --problem with --rule-violated.",
    ].join("\n"),
    { ruleIds: left.map(({ ruleId }) => ruleId) },
  );
}

/** Refuses evidence that is not a line of a file the change touches. */
async function refuseFalseEvidence(
  root: string,
  judged: readonly JudgedRule[],
  change: ReviewedChange,
  ports: ReviewRulePorts,
): Promise<void> {
  for (const { ruleId, evidence } of judged) {
    if (evidence === null) continue;
    const refused = (why: string) =>
      new CommandFailure(
        "work_rule_evidence_invalid",
        `The evidence for ${ruleId}, ${evidenceText(evidence)}, ${why}; no verdict was given.`,
        { ruleId },
      );
    if (!change.paths.has(evidence.path))
      throw refused(`is not in a file the change touches since ${change.base}`);
    const lines = await ports.lines(root, change, evidence.path);
    if (evidence.line > lines) throw refused(`is past the file's last line, ${lines}`);
  }
}

/**
 * The `review` results of a verdict, checked before anything is written. An approval of a commit
 * judges every rule with a `review` point that the change reaches (ADR-0890); any other verdict
 * judges the rules it names. Rules, a change, or a line that cannot be read refuse the verdict with
 * the reason, never pass it unchecked (owner rule `rule_71ba2fb394f82b0827829cd2`).
 */
export async function reviewRuleResults(
  at: WorkMoveAt,
  values: ReviewRuleValues,
  verdict: ReviewRuleVerdict,
  ports: ReviewRulePorts = defaultReviewRulePorts,
): Promise<OwnerRulePointResult[]> {
  const { commit } = verdict;
  const root = at.repositoryRoot;
  const judged = judgedRules(values, verdict.verdict, commit);
  const whole = verdict.verdict === "approve" && commit !== null;
  if (judged.length === 0 && !whole) return [];
  const points = await readReviewPoints(root, ports);
  refuseUnreviewed(judged, points);
  if (points.length === 0) return [];
  if (commit !== null && (whole || judged.some(({ evidence }) => evidence !== null)))
    try {
      const change = await ports.change(root, commit);
      if (whole) refuseUnjudged(judged, points, change);
      await refuseFalseEvidence(root, judged, change, ports);
    } catch (error) {
      if (!(error instanceof GitRunError)) throw error;
      throw new CommandFailure(
        "work_review_change_unreadable",
        `Lervo could not read what ${commit} changes (${error.message}), so it cannot check the verdict's owner rules; no verdict was given.`,
        {},
        { cause: error },
      );
    }
  const checks = new Map(points.map(({ ruleId, check }) => [ruleId, check]));
  return judged.map(({ ruleId, outcome, evidence, reason }) => ({
    at: at.now.toISOString(),
    ruleId,
    point: "review",
    outcome,
    check: checks.get(ruleId)!,
    provider: at.caller.session.provider,
    sessionDigest: sha256(at.caller.session.providerSessionId),
    agentId: at.caller.agent.agentId,
    subject: reviewSubject(verdict.itemId, commit),
    ...(evidence === null ? {} : { evidence: evidenceText(evidence) }),
    ...(reason === null ? {} : { reason }),
  }));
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
