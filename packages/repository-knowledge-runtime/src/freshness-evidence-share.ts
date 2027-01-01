// How the evidence bytes of one bundle are shared among what still has to be read (ADR-1119): an
// item takes what it needs while the needs of the others stay covered, and only when they do not
// fit together is the largest cut first, to one level for all.

import type { DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { changedPathDiff, changedPathDiffBytes } from "./freshness-changed-path-text.js";
import { freshnessFileListingText, type FreshnessFileListing } from "./freshness-file-listing.js";

/** The evidence bytes one bundle always has room for. */
const MINIMUM_TOTAL_EVIDENCE_BYTES = 80 * 1024;
/** What the changed paths and removed names leave of it for the excerpts of related documents. */
const RELATED_DOCUMENT_BYTES = 12 * 1024;
/**
 * ADR-1070: what each changed path and removed name adds room for once many of them share the
 * minimum, so a path among many keeps some evidence and pages carry the rest. It is also what a
 * path without a diff is counted to need until it is read.
 */
export const EVIDENCE_BYTES_PER_PATH = 4 * 1024;
/** The evidence bytes of a bundle over `items` changed paths and removed names. */
export const evidenceByteBound = (items: number) =>
  Math.max(MINIMUM_TOTAL_EVIDENCE_BYTES, items * EVIDENCE_BYTES_PER_PATH);

/**
 * The most whole bytes one of `needs` may take so that all of them, each cut to it, fit `bytes`. A
 * level with a fraction would let the cut ones take a byte of what a smaller one needs.
 */
function evenLevel(needs: readonly number[], bytes: number): number {
  let left = bytes;
  for (const [index, need] of [...needs].sort((first, second) => first - second).entries()) {
    const level = Math.floor(left / (needs.length - index));
    if (need > level) return level;
    left -= need;
  }
  return Number.POSITIVE_INFINITY;
}

/** The bytes the item that needs `need` may take of `bytes` with `others` still to be read. */
export function freshnessEvidenceShare(
  need: number,
  others: readonly number[],
  bytes: number,
): number {
  const level = evenLevel([need, ...others], bytes);
  const kept = others.reduce((sum, other) => sum + Math.min(other, level), 0);
  return Math.max(0, bytes - kept);
}

type ChangedPath = DocumentFreshnessFindingV1["connectedPathChanges"][number];

/**
 * The whole diff of every change that has one, and the evidence bytes that each change, then each
 * removed name, and last the related documents need, before any is read. A change that `listingOf`
 * tells by a list (ADR-1218) needs only the bytes of its list.
 */
export async function evidenceNeeds(
  root: string,
  finding: DocumentFreshnessFindingV1,
  changes: readonly ChangedPath[],
  listingOf: (change: ChangedPath, diff: string) => Promise<FreshnessFileListing | null>,
): Promise<{
  wholeDiffs: Map<ChangedPath, string>;
  listings: Map<ChangedPath, FreshnessFileListing>;
  needs: number[];
}> {
  const wholeDiffs = new Map<ChangedPath, string>();
  const listings = new Map<ChangedPath, FreshnessFileListing>();
  const needs: number[] = [];
  for (const change of changes) {
    const diff =
      change.disposition === "deleted" ? null : await changedPathDiff(root, finding, change);
    const listing = diff === null ? null : await listingOf(change, diff);
    if (listing !== null) listings.set(change, listing);
    else if (diff !== null) wholeDiffs.set(change, diff);
    const own =
      listing === null ? diff : freshnessFileListingText(change.renamedTo ?? change.path, listing);
    needs.push(
      (own === null ? EVIDENCE_BYTES_PER_PATH : changedPathDiffBytes(change, own)) +
        // What replaced a moved path is read beside its diff.
        (change.disposition === "renamed" ? EVIDENCE_BYTES_PER_PATH : 0),
    );
  }
  needs.push(...(finding.removedNames ?? []).map(() => EVIDENCE_BYTES_PER_PATH));
  return { wholeDiffs, listings, needs: [...needs, RELATED_DOCUMENT_BYTES] };
}
