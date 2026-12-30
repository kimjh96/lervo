import { RepositoryFileReadCache } from "./file-read-cache.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledgeFingerprinted } from "./scanner.js";
import { SourceUnitCache } from "./source-unit-cache.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/**
 * Scans with the per-file caches and stores them as soon as the scan ends (ADR-0838), so a deadline
 * that passes in a later stage does not throw away the readings and extractions this scan paid
 * for. A scan that fails or is abandoned stores what it finished and then fails as it would have.
 * A write that fails on that path is remembered by `store`, whose owner records it (item 4).
 */
export async function scanKeepingFileCaches(
  input: RepositoryKnowledgeScanInput,
  store: PreparationCacheStore,
  observations: RepositoryScanObservations,
  /** Whether the caller reads the text of these bytes; every other unchanged text is deferred. */
  needsText?: (path: string, contentHash: string) => boolean,
): Promise<{
  /** Units the cache served hold only their identities (ADR-0842). */
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  fingerprint: RepositoryScanFingerprint | null;
  unstoredScanCaches: UnstoredPreparationCache[];
}> {
  const sourceUnitCache = new SourceUnitCache(await store.read("source-units"));
  const fileReadCache = new RepositoryFileReadCache(
    await store.read("file-reads"),
    Date.now,
    needsText,
  );
  const scanned = await scanRepositoryKnowledgeFingerprinted(
    { ...input, fileReadCache },
    observations,
    sourceUnitCache,
  ).catch(async (error: unknown) => {
    // A scan that learned nothing before it stopped does not know that what is stored is enough.
    await store.write([
      ["file-reads", fileReadCache.abandonedSnapshot() ?? undefined],
      ["source-units", sourceUnitCache.abandonedSnapshot() ?? undefined],
    ]);
    throw error;
  });
  const unstoredScanCaches = await store.write([
    ["file-reads", fileReadCache.snapshot()],
    ["source-units", sourceUnitCache.snapshot()],
  ]);
  // Unchanged packed units need not stay alive while the caller works on the scan.
  sourceUnitCache.release();
  fileReadCache.release();
  return { ...scanned, unstoredScanCaches };
}
