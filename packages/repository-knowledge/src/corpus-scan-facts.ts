import { heldScanPaths, type HeldScanPath } from "./found-scan-sources.js";
import type { ScanSourceChanges } from "./kept-scan-index.js";
import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "./types.js";
import { unsearchedDocuments, type UnsearchedDocument } from "./unsearched-documents.js";

/**
 * What a patch of a kept corpus needs of the scan the corpus was prepared from, beside the scan's
 * index and fingerprint. Each list is short in a repository of any size: it names exceptions.
 */
export interface CorpusScanFacts {
  /** The generated files the scan left out. */
  generatedPathsLeftOut: readonly string[];
  /** The links and excluded names the scan has a source of; its fingerprint names every file. */
  unfollowed: readonly HeldScanPath[];
  /** Every current document without searchable text, of which a query's answer names a few. */
  unsearched: readonly UnsearchedDocument[];
  /** The concepts whose registration yielded to another current document (ADR-0906). */
  yieldedConceptIds: readonly string[];
}

export function corpusScanFacts(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  { unsearched, yieldedConceptIds }: Pick<CorpusScanFacts, "unsearched" | "yieldedConceptIds">,
): CorpusScanFacts {
  return {
    generatedPathsLeftOut: scan.generatedPathsLeftOut,
    unfollowed: heldScanPaths(scan.sources).filter(notWalkedFile),
    unsearched,
    yieldedConceptIds,
  };
}

/** The facts of the scan after these changes, which move neither generated files nor a yielding. */
export function changedCorpusScanFacts(
  facts: CorpusScanFacts,
  { placed, gone }: ScanSourceChanges,
): CorpusScanFacts {
  const sources = placed.map(({ source }) => source);
  const left = new Set([...gone, ...sources.map(({ path }) => path)]);
  const standing = ({ path }: { path: string }) => !left.has(path);
  return {
    ...facts,
    unfollowed: [
      ...facts.unfollowed.filter(standing),
      ...heldScanPaths(sources).filter(notWalkedFile),
    ],
    unsearched: [...facts.unsearched.filter(standing), ...unsearchedDocuments(sources, new Set())],
  };
}

function notWalkedFile({ kind }: HeldScanPath): boolean {
  return kind !== "file";
}
