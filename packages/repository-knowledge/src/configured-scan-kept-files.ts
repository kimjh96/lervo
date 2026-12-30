import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { documentPath } from "./document-layout-snapshot.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { isInstructionCatalogPath } from "./durable-instruction-catalog.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import { repositoryScanFingerprintHolds } from "./scan-fingerprint.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { scannedBytesCheck } from "./scanned-bytes.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { StoredDocumentFacts } from "./stored-document-facts.js";
import type {
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositoryKnowledgeScanOptions,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/**
 * Whether a plan or a lint reads this file's text from the scan: a document, an instruction, or a
 * file of an agent's artifacts. The one plan that asks any other file reads it itself, and only
 * when a document moves (`repository-layout-references.ts`).
 */
function readByPlans(path: string): boolean {
  const kind = repositorySourceKindForPath(path);
  return (
    documentPath.test(path) ||
    kind === "documentation" ||
    kind === "instruction" ||
    repositoryAgentArtifactForPath(path) !== undefined
  );
}

type ConfiguredScanOptions = Pick<RepositoryKnowledgeScanOptions, "supplementalSources">;

async function configuredScanInput(root: string, options: ConfiguredScanOptions) {
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
  const [manifest, policy, generatedPaths] = await Promise.all([
    loadProjectManifest(root),
    loadRepositoryKnowledgePolicy(root),
    recordedGeneratedKnowledgePaths(root),
  ]);
  return {
    repositoryRoot: root,
    projectId: manifest.projectId,
    policy,
    generatedPaths,
    ...(options.supplementalSources === undefined
      ? {}
      : { supplementalSources: options.supplementalSources }),
  };
}

/**
 * The configured scan of a repository for one command that inspects it and plans without applying.
 * It takes an unchanged file's units from the caches that a query and a lint keep, and stores its
 * own there, so one edit costs the reading and the parse of one file (ADR-1058). The plans still
 * read every document's text; what a lint asks of one comes from the kept facts (ADR-1081).
 */
export async function scanConfiguredKeepingFiles(
  repositoryRoot: string,
  options: ConfiguredScanOptions = {},
): Promise<{
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  documentFacts: DocumentTextFactsReader;
  unstoredPreparationCaches: UnstoredPreparationCache[];
}> {
  const root = resolve(repositoryRoot);
  const input = await configuredScanInput(root, options);
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const kept = new StoredDocumentFacts(await store.read("document-facts"));
    const { scan, unstoredScanCaches } = await scanKeepingFileCaches(
      input,
      store,
      new RepositoryScanObservations(Date.now),
      readByPlans,
    );
    const { factsOf, snapshot } = kept.settle(scan.sources);
    const unstoredFacts = await store.write([["document-facts", snapshot]]);
    return {
      scan,
      documentFacts: factsOf,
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
  const input = await configuredScanInput(root, {});
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const { scan, fingerprint } = await scanKeepingFileCaches(
      input,
      store,
      new RepositoryScanObservations(Date.now),
      needsText,
    );
    return {
      policy: input.policy,
      scan,
      stillHolds: async () => {
        if (fingerprint === null) return false;
        // An input that cannot be read now vouches for nothing, and the ID was already made.
        const now = await configuredScanInput(root, {}).catch(() => null);
        return (
          now !== null &&
          repositoryScanInputsDigest(now) === repositoryScanInputsDigest(input) &&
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
