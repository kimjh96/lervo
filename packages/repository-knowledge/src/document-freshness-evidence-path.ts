import { isLervoCheckoutLocal, lervoRelativePaths } from "@lervo/project";

import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { knowledgeStoreMigrationDecision } from "./knowledge-store-migration-inventory.js";
import {
  repositorySourceClassificationForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/**
 * ADR-1070: whether a path below `.lervo/` is reviewed repository content, such as the policy or a
 * role. A checkout's own state and data are not, and neither is a record the Lervo store holds.
 */
function lervoRepositoryContent(path: string): boolean {
  if (isLervoCheckoutLocal(path) || isLervoCheckoutLocal(`${path}/`)) return false;
  const decision = knowledgeStoreMigrationDecision(path)?.decision;
  return decision === undefined || decision === "stays";
}

/** Only the repository's own `.lervo` folder is known; one further down is another project's. */
function lervoPathAllowed(path: string): boolean {
  const depth = path.split("/").indexOf(lervoRelativePaths.root);
  return depth === -1 || (depth === 0 && lervoRepositoryContent(path));
}

/**
 * Whether a path may be named and bound as freshness evidence. A folder may pass although a file in
 * it may not be sent: `freshnessEvidenceFileAllowed` decides that for each file.
 */
export function freshnessEvidencePathAllowed(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1_024 &&
    !path.startsWith("/") &&
    !path.split("/").some((part) => part === ".." || part === ".git") &&
    lervoPathAllowed(path) &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    repositorySourceClassificationForPath(path) === "ordinary"
  );
}

/**
 * Whether a file's bytes may be sent as freshness evidence. The scanner never reads a file whose
 * name says that it may hold secrets, and its bytes are no evidence either. Only a file is asked
 * this way: a folder named for tokens may hold files that are evidence.
 */
export function freshnessEvidenceFileAllowed(path: string): boolean {
  return freshnessEvidencePathAllowed(path) && !secretCandidatePath(path);
}

/**
 * ADR-1100: whether a file that Lervo searched for, and no document named, may be freshness
 * evidence. The policy's `exclude` says what is not this repository's knowledge, so such a file is
 * no place to send a reader. The repository's own reviewed `.lervo` files stay evidence (ADR-1070).
 */
export function compileFoundFreshnessEvidence(
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): (path: string) => boolean {
  const excluded = compileKnowledgeScannerExclusion(policy);
  return (path) =>
    freshnessEvidenceFileAllowed(path) &&
    (path.startsWith(`${lervoRelativePaths.root}/`) || !excluded(path));
}
