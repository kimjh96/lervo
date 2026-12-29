import { documentPath } from "./document-layout-snapshot.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/** Whether a lint keeps what each file came to for the next one, or reads every file. */
export type LintPreparationCache = "reuse" | "disabled";

/**
 * The one scan a lint judges the repository by (ADR-1058). With the per-file caches an unchanged
 * file other than a document is not read, and no unchanged file is parsed; a document is always
 * read, because the reference and staleness findings are made from its text.
 */
export async function scanForLint(
  input: RepositoryKnowledgeScanInput,
  /** Where the per-file caches are kept; without it every file is read. */
  store: PreparationCacheStore | undefined,
): Promise<{
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  unstoredPreparationCaches: UnstoredPreparationCache[];
}> {
  if (store === undefined)
    return { scan: await scanRepositoryKnowledge(input), unstoredPreparationCaches: [] };
  const { scan, unstoredScanCaches } = await scanKeepingFileCaches(
    input,
    store,
    new RepositoryScanObservations(Date.now),
    (path) => documentPath.test(path),
  );
  return { scan, unstoredPreparationCaches: unstoredScanCaches };
}

/** Sources the walk decides before it asks whether Lervo generated the file. */
const decidedBeforeGenerated = new Set<string | undefined>(["policy_excluded", "symbolic_link"]);

/**
 * Whether `scan` holds what a scan that leaves out every recorded generated path would hold.
 * Normalization reads the manifests more strictly than lint does, so a malformed manifest can
 * name a path for one and not for the other; then it needs a scan of its own.
 */
export async function leavesOutRecordedGenerations(
  root: string,
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): Promise<boolean> {
  const recorded = await recordedGeneratedKnowledgePaths(root);
  return (
    scan.generatedPathsLeftOut.every((path) => recorded.has(path)) &&
    !scan.sources.some(
      (source) => recorded.has(source.path) && !decidedBeforeGenerated.has(source.reason),
    )
  );
}
