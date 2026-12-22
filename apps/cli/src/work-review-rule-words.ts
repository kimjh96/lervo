// ADR-0890: what a requester's call says of the owner rules a review judged, read back from the
// day's point results. A review that recorded none, and a record that does not read, are said, so
// an approval never looks judged on rules nobody named.
import type { WorkRecord } from "@lervo/repository-knowledge";
import {
  readOwnerRulePointResults,
  type OwnerRulePointResult,
} from "@lervo/repository-knowledge-runtime";

/** What a verdict is recorded under, so its results are found again. */
export const reviewSubject = (itemId: string, commit: string | null) =>
  `work:${itemId}@${commit ?? "none"}`;

/** The review results of one verdict, or `unreadable` when the day's record does not read whole. */
export type ReviewRuleReading =
  { readonly results: readonly OwnerRulePointResult[]; readonly skipped: number } | "unreadable";

/** The latest verdict a shown result gives, or null when it gives none. */
export function verdictGiven(record: WorkRecord) {
  if (record.result?.verdict == null) return null;
  return record.verdicts.at(-1) ?? null;
}

/** Reads the verdict's results from the file of the UTC day it was given. */
export async function readReviewRules(
  root: string,
  itemId: string,
  given: { readonly commit: string | null; readonly at: string },
): Promise<ReviewRuleReading> {
  const read = await readOwnerRulePointResults(root, given.at.slice(0, 10));
  if (read === "unreadable") return read;
  const subject = reviewSubject(itemId, given.commit);
  return {
    results: read.results.filter((each) => each.point === "review" && each.subject === subject),
    skipped: read.skipped,
  };
}

/**
 * The rules with the line each rests on, rules on one line together: the requester sees where to
 * look, and one line given for many rules reads as what it is.
 */
function atTheirLines(results: readonly OwnerRulePointResult[]): string {
  const rulesAt = new Map<string | undefined, string[]>();
  for (const { ruleId, evidence } of results)
    rulesAt.set(evidence, [...(rulesAt.get(evidence) ?? []), ruleId]);
  return [...rulesAt]
    .map(
      ([line, ids]) => `${ids.join(", ")} ${line === undefined ? "without a line" : `at ${line}`}`,
    )
    .join("; ");
}

/** One clause for the result's line. */
export function reviewRuleWords(reading: ReviewRuleReading | undefined): string {
  if (reading === undefined) return "owner rules judged: unknown, this process does not read them";
  if (reading === "unreadable") return "owner rules judged: unknown, the day's record did not read";
  const { results, skipped } = reading;
  const unread =
    skipped === 0
      ? ""
      : `; ${skipped} ${skipped === 1 ? "line" : "lines"} of that day's record did not read`;
  if (results.length === 0) return `owner rules judged: none recorded${unread}`;
  const said = (
    outcome: OwnerRulePointResult["outcome"],
    name: string,
    detail?: (of: readonly OwnerRulePointResult[]) => string,
  ) => {
    const of = results.filter((each) => each.outcome === outcome);
    return `${of.length} ${name}${of.length === 0 || detail === undefined ? "" : ` (${detail(of)})`}`;
  };
  const whys = (of: readonly OwnerRulePointResult[]) =>
    of.map(({ ruleId, reason }) => `${ruleId}: ${reason}`).join("; ");
  const counts = [
    said("kept", "kept", atTheirLines),
    said("violated", "violated", atTheirLines),
    said("untouched", "not touched"),
    said("unknown", "not known", whys),
  ];
  return `owner rules judged: ${counts.join(", ")}${unread}`;
}
