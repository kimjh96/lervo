import { resolve } from "node:path";

import { loadProjectManifest, type DecisionTaxonomy } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import {
  KeptConceptFiles,
  readConceptRegistry,
  type ConceptRegistryReading,
} from "./concept-registry-reading.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { documentPath } from "./document-layout-snapshot.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { isInstructionCatalogPath } from "./durable-instruction-catalog.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGenerations, type RecordedGenerations } from "./recorded-generations.js";
import { layoutTextReader } from "./repository-layout-source-classification.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { repositoryScanFingerprintHolds } from "./scan-fingerprint.js";
import { scanFollowingChanges } from "./scan-following-changes.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { scannedBytesCheck } from "./scanned-bytes.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { StoredDocumentFacts } from "./stored-document-facts.js";
import type {
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/**
 * Whether a plan reads this file's text from the scan although its facts are kept: an instruction,
 * a file of an agent's artifacts, or a document whose place follows its text. The one plan that
 * asks any other file reads it itself, and only when a document moves
 * (`repository-layout-references.ts`). Without a readable layout every document's text is held.
 */
function readByPlans(taxonomy: DecisionTaxonomy | null): (path: string) => boolean {
  const placedByText =
    taxonomy === null
      ? (path: string): boolean => documentPath.test(path)
      : layoutTextReader(taxonomy);
  return (path) =>
    repositorySourceKindForPath(path) === "instruction" ||
    repositoryAgentArtifactForPath(path) !== undefined ||
    placedByText(path);
}

async function configuredScanInput(root: string, signal?: AbortSignal) {
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
  const [manifest, policy, generations] = await Promise.all([
    loadProjectManifest(root),
    loadRepositoryKnowledgePolicy(root),
    recordedGenerations(root),
  ]);
  const input = {
    repositoryRoot: root,
    projectId: manifest.projectId,
    policy,
    generatedPaths: generations.paths,
    ...(signal === undefined ? {} : { signal }),
  };
  return { input, manifest, generations };
}

/** A configured scan with what an inspection's plans and lint ask of its unchanged documents. */
export interface KeptRepositoryReadings {
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  documentFacts: DocumentTextFactsReader;
  /** Absent when the registry cannot be read as a whole; each plan then reads it and says why. */
  preparedConcepts: ConceptRegistryReading | undefined;
  /** What Lervo's generations record; the scan leaves their paths out. */
  generations: RecordedGenerations;
}

/**
 * The configured scan of a repository for one inspection that plans without applying.
 * It takes an unchanged file's units from the caches that a query and a lint keep, and stores its
 * own there, so one edit costs the reading and the parse of one file (ADR-1058). What the plans and
 * the lint ask of an unchanged document comes from its kept facts (ADR-1081), so they are given
 * `documentFacts` with the scan. It holds the repository alone: whoever judges citations is given
 * the evidence apart (ADR-1177).
 */
export async function scanConfiguredKeepingFiles(
  repositoryRoot: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<
  KeptRepositoryReadings & {
    manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
    policy: RepositoryKnowledgePolicy;
    unstoredPreparationCaches: UnstoredPreparationCache[];
  }
> {
  const root = resolve(repositoryRoot);
  const [{ input, manifest, generations }, { taxonomy }] = await Promise.all([
    configuredScanInput(root, signal),
    loadDocumentLayoutContract(root),
  ]);
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const kept = new StoredDocumentFacts(await store.read("document-facts"));
    const readByAPlan = readByPlans(taxonomy);
    const { scan, unstoredScanCaches } = await scanFollowingChanges({
      input,
      store,
      observations: new RepositoryScanObservations(Date.now),
      needsText: (path, contentHash) => readByAPlan(path) || kept.needsText(path, contentHash),
    });
    const { factsOf, snapshot } = kept.settle(scan.sources);
    const conceptFiles = new KeptConceptFiles(await store.read("concept-files"), root, Date.now);
    const preparedConcepts = await readConceptRegistry(root, conceptFiles).catch(() => undefined);
    const unstoredFacts = await store.write([
      ["document-facts", snapshot],
      ["concept-files", preparedConcepts === undefined ? undefined : conceptFiles.snapshot()],
    ]);
    return {
      manifest,
      policy: input.policy,
      scan,
      documentFacts: factsOf,
      preparedConcepts,
      generations,
      unstoredPreparationCaches: [...unstoredScanCaches, ...unstoredFacts],
    };
  });
}

/** A snapshot ID with a check that it names the repository's bytes as they still are. */
interface CheckedKnowledgeSnapshot {
  snapshotId: string;
  /**
   * Whether nothing the scan read has changed since, a change that was put back included: a file's
   * stamp moves with every write, whatever the write leaves there. False when that cannot be seen.
   */
  stillHolds(): Promise<boolean>;
}

/**
 * The configured scan from the same caches, for a caller that has nobody to tell of a cache that
 * was not stored: only the record of it says so (ADR-0838).
 */
async function scanConfiguredUnattended(
  repositoryRoot: string,
  needsText: (path: string) => boolean,
): Promise<{
  policy: RepositoryKnowledgePolicy;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  stillHolds: CheckedKnowledgeSnapshot["stillHolds"];
}> {
  const root = resolve(repositoryRoot);
  const { input } = await configuredScanInput(root);
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const { scan, fingerprint } = await scanFollowingChanges({
      input,
      store,
      observations: new RepositoryScanObservations(Date.now),
      needsText,
    });
    return {
      policy: input.policy,
      scan,
      stillHolds: async () => {
        if (fingerprint === null) return false;
        // An input that cannot be read now vouches for nothing, and the ID was already made.
        const now = await configuredScanInput(root).catch(() => null);
        return (
          now !== null &&
          repositoryScanInputsDigest(now.input) === repositoryScanInputsDigest(input) &&
          (await repositoryScanFingerprintHolds(
            fingerprint,
            scannedBytesCheck(scan.sources, input.policy.publicationRoot),
            new RepositoryScanObservations(Date.now),
          ))
        );
      },
    };
  });
}

/**
 * The snapshot ID that the configured scan of a repository has. An ID names bytes by their hashes,
 * so no unchanged file is read, documents included (ADR-1107).
 */
export async function snapshotConfiguredKeepingFiles(
  repositoryRoot: string,
): Promise<CheckedKnowledgeSnapshot> {
  const { scan, stillHolds } = await scanConfiguredUnattended(repositoryRoot, () => false);
  return { snapshotId: scan.snapshotId, stillHolds };
}

/** The configured scan with the texts an instruction catalog names, and no other unchanged text. */
export async function scanInstructionsKeepingFiles(
  repositoryRoot: string,
): Promise<Pick<Awaited<ReturnType<typeof scanConfiguredUnattended>>, "policy" | "scan">> {
  const { policy, scan } = await scanConfiguredUnattended(repositoryRoot, isInstructionCatalogPath);
  return { policy, scan };
}
