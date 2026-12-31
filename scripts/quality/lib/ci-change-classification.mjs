/** The coverage of a push to `main` that takes the pass of the landing that made it (ADR-1187). */
export const LANDED_COVERAGE = "landed";

const maximumChangedPaths = 20_000;

/**
 * Selects full coverage unless every changed path is documentation. Release intent never defers
 * tests (ADR-0690): batched releases merge a pull request that adds intent without preparing it.
 */
export function classifyCiChanges(paths, forceFull = false) {
  if (forceFull) return { coverage: "full", reason: "explicit_full_verification" };
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > maximumChangedPaths)
    return { coverage: "full", reason: "changed_paths_unknown" };
  const documentationOnly = paths.every(
    (path) =>
      typeof path === "string" &&
      /^docs\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.md$/u.test(path) &&
      !path.split("/").some((part) => ["test", "tests", "fixtures"].includes(part)),
  );
  return documentationOnly
    ? { coverage: "documentation_only", reason: "documentation_paths_only" }
    : { coverage: "full", reason: "code_or_unknown_path" };
}
