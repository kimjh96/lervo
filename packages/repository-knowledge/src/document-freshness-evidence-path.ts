import { isLervoCheckoutLocal, lervoRelativePaths } from "@lervo/project";

import { knowledgeStoreMigrationDecision } from "./knowledge-store-migration-inventory.js";
import {
  repositorySourceClassificationForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";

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

/** Whether a path's bytes may be sent as freshness evidence. */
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
 * Whether a path may be cited as the source that held a removed code name. Its removed lines are
 * sent, so a file the scanner never reads because its name says it holds secrets is no such source.
 */
export function removedNameSourceAllowed(path: string): boolean {
  return freshnessEvidencePathAllowed(path) && !secretCandidatePath(path);
}
