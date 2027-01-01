// The text one changed path goes with in a question, and what its evidence item says: the diff or
// excerpts of the change, or the list that tells of a file too large to carry (ADR-1218).
import type { DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { changedPathDiffBytes, changedPathText } from "./freshness-changed-path-text.js";
import { freshnessDocumentTerms } from "./freshness-document-terms.js";
import type { evidenceNeeds } from "./freshness-evidence-share.js";
import {
  freshnessFileListing,
  freshnessFileListingText,
  type FreshnessFileListing,
} from "./freshness-file-listing.js";
import { freshnessBlob } from "./freshness-git-evidence.js";

/** ADR-1218: the list of a file whose change is over `maximumFileBytes`, or null for every other. */
export function fileListings(
  input: {
    repositoryRoot: string;
    finding: DocumentFreshnessFindingV1;
    content: Buffer;
    maximumFileBytes?: number;
  },
  /** The text of the document that the question carries. */
  text: string,
  /** What an earlier answer to the question said it lacked. */
  lacked: string,
): Parameters<typeof evidenceNeeds>[3] {
  const { finding, maximumFileBytes = Number.POSITIVE_INFINITY } = input;
  return async (change, diff) => {
    if (changedPathDiffBytes(change, diff) <= maximumFileBytes) return null;
    const path = change.renamedTo ?? change.path;
    const current = await freshnessBlob(input.repositoryRoot, finding.currentRevision, path);
    if (current === null) return null;
    const documentText = input.content.toString("utf8");
    return freshnessFileListing({
      diff,
      path,
      text: current.toString("utf8"),
      terms: freshnessDocumentTerms({ finding, documentText, text, path }),
      lacked,
    });
  };
}

/** The text a changed path goes with: none of its own when a list tells of it. */
export const suppliedText = (
  listing: FreshnessFileListing | undefined,
  whole: Parameters<typeof changedPathText>[0],
): ReturnType<typeof changedPathText> =>
  listing === undefined ? changedPathText(whole) : { diff: null, excerpts: [], truncated: false };

/** What the evidence of a changed path says: a reviewer of a correction sees only this. */
export const changeEvidenceText = (
  path: string,
  supplied: { diff: string | null; excerpts: string[]; listing: FreshnessFileListing | undefined },
): string =>
  supplied.listing === undefined
    ? [path, supplied.diff ?? "", ...supplied.excerpts].join("\n")
    : freshnessFileListingText(path, supplied.listing);
