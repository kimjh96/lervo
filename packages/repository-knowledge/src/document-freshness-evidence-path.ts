import {
  repositorySourceClassificationForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";

/** Whether a path's bytes may be sent as freshness evidence. */
export function freshnessEvidencePathAllowed(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 1_024 &&
    !path.startsWith("/") &&
    !path.split("/").some((part) => part === ".." || part === ".git" || part === ".lervo") &&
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
