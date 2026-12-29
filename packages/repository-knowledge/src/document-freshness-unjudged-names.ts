/**
 * ADR-1070, decision 12: the documents freshness never judges, because their names mark a possible
 * secret and Lervo sends no text of such a file. They are named, so nobody takes them for current.
 */

import { trackedBlobs } from "./document-code-name-sources.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { secretCandidatePath } from "./repository-source-classification.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/** Those documents of the checkout's current commit, by path; null when Git cannot list them. */
export async function documentsUnjudgedForTheirNames(
  root: string,
  policy: RepositoryKnowledgePolicy,
): Promise<string[] | null> {
  const { recordRoots } = documentFreshnessPolicy(policy);
  try {
    const { documents } = await trackedBlobs(
      root,
      "HEAD",
      compileKnowledgeScannerExclusion(policy),
    );
    return [...documents.keys()]
      .filter((path) => secretCandidatePath(path) && !documentFreshnessRecord(path, recordRoots))
      .sort();
  } catch {
    return null;
  }
}
