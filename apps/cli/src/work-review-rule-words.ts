// ADR-0889: what a requester's call says of the owner rules a review judged, read back from the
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
  const of = (outcome: OwnerRulePointResult["outcome"]) =>
    results.filter((each) => each.outcome === outcome);
  const kept = of("kept");
  const bare = kept.filter(({ evidence }) => evidence === undefined).length;
  const violated = of("violated").map(({ ruleId, evidence }) =>
    evidence === undefined ? ruleId : `${ruleId} at ${evidence}`,
  );
  return `owner rules judged: ${kept.length} kept${bare === 0 ? "" : ` (${bare} without a line)`}, ${violated.length} violated${violated.length === 0 ? "" : ` (${violated.join(", ")})`}, ${of("untouched").length} not touched${unread}`;
}
