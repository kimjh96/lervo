import { documentReferenceReader, type DocumentDerivations } from "./document-derivations.js";
import { heldTextFactsReader, type DocumentTextFactsReader } from "./document-text-facts.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { scanFollowingChanges } from "./scan-following-changes.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import { StoredDocumentFacts } from "./stored-document-facts.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/** Whether a lint keeps what each file came to for the next one, or reads every file. */
export type LintPreparationCache = "reuse" | "disabled";

/**
 * The one scan a lint judges the repository by (ADR-1058), and what the lint asks of each
 * document's text. With the kept readings no unchanged file is read or parsed: an unchanged
 * document is judged by the facts an earlier lint read from it (ADR-1081).
 */
export async function scanForLint(
  input: RepositoryKnowledgeScanInput,
  options: {
    /** Where the kept readings are; without it every file is read. */
    store: PreparationCacheStore | undefined;
    derivations: DocumentDerivations | undefined;
  },
): Promise<{
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  factsOf: DocumentTextFactsReader;
  unstoredPreparationCaches: UnstoredPreparationCache[];
}> {
  const { store } = options;
  if (store === undefined)
    return {
      scan: await scanRepositoryKnowledge(input),
      factsOf: heldTextFactsReader(documentReferenceReader(options.derivations)),
      unstoredPreparationCaches: [],
    };
  const kept = new StoredDocumentFacts(await store.read("document-facts"));
  const { scan, unstoredScanCaches } = await scanFollowingChanges({
    input,
    store,
    observations: new RepositoryScanObservations(Date.now),
    needsText: (path, contentHash) => kept.needsText(path, contentHash),
  });
  const { factsOf, snapshot } = kept.settle(scan.sources);
  const unstoredFacts = await store.write([["document-facts", snapshot]]);
  return {
    scan,
    factsOf,
    unstoredPreparationCaches: [...unstoredScanCaches, ...unstoredFacts],
  };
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
