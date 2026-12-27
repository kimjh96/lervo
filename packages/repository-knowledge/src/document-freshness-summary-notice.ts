import {
  documentFreshnessAreas,
  documentFreshnessSummarySet,
  documentFreshnessSummarySetChange,
} from "./document-freshness-summary-set.js";
import type { RelationWebDocuments } from "./relation-web.js";

/**
 * ADR-0716 section 6: each document the change moved into or out of the summary set, such as
 * "README.md leaves the summary set (3 areas, needs 4)". Null when the set did not change or the
 * web before the turn is unknown.
 */
export function documentFreshnessSummaryNotice(
  webs: { before: RelationWebDocuments; after: RelationWebDocuments } | null,
  living: (web: RelationWebDocuments) => (path: string) => boolean,
  minimumAreas: number,
): string | null {
  if (webs === null) return null;
  const { before, after } = webs;
  const change = documentFreshnessSummarySetChange({
    before: documentFreshnessSummarySet({ web: before, living: living(before), minimumAreas }),
    after: documentFreshnessSummarySet({ web: after, living: living(after), minimumAreas }),
    areasAfter: (path) => documentFreshnessAreas(after, path, living(after)),
  });
  const lines = [
    ...change.added.map(
      (item) => `${item.documentPath} enters the summary set (${item.areas} areas)`,
    ),
    ...change.removed.map(
      (item) =>
        `${item.documentPath} leaves the summary set (${item.areas} areas, needs ${minimumAreas})`,
    ),
  ];
  return lines.length === 0 ? null : lines.map((line) => `Lervo: ${line}.`).join("\n");
}
