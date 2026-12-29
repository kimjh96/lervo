/**
 * ADR-1070, decision 12: the documents freshness never judges, because Lervo sends no text of a
 * file with such a name or folder. They are named, so nobody takes them for current.
 */

import { trackedBlobs } from "./document-code-name-sources.js";
import { freshnessEvidenceFileAllowed } from "./document-freshness-evidence-path.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/** Git could not list the commit's files; the detail is what it said. */
const UNJUDGED_NAMES_UNREADABLE = "freshness_unjudged_names_unreadable";
const MAXIMUM_DETAIL_CHARACTERS = 200;

/** The documents by path, or why they are unknown, so that a missing list is not read as none. */
export type DocumentsUnjudgedForTheirNames =
  | { status: "read"; paths: string[] }
  | { status: "unavailable"; reasonCode: typeof UNJUDGED_NAMES_UNREADABLE; detail: string };

/** Those documents of the checkout's current commit. */
export async function documentsUnjudgedForTheirNames(
  root: string,
  policy: RepositoryKnowledgePolicy,
): Promise<DocumentsUnjudgedForTheirNames> {
  const { recordRoots } = documentFreshnessPolicy(policy);
  try {
    const { documents } = await trackedBlobs(
      root,
      "HEAD",
      compileKnowledgeScannerExclusion(policy),
    );
    const paths = [...documents.keys()]
      .filter(
        (path) =>
          !freshnessEvidenceFileAllowed(path) && !documentFreshnessRecord(path, recordRoots),
      )
      .sort();
    return { status: "read", paths };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: "unavailable",
      reasonCode: UNJUDGED_NAMES_UNREADABLE,
      detail: detail.slice(0, MAXIMUM_DETAIL_CHARACTERS),
    };
  }
}
