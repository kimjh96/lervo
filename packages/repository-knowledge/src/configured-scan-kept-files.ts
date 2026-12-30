import { resolve } from "node:path";

import { loadProjectManifest, type DecisionTaxonomy } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { documentPath } from "./document-layout-snapshot.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { layoutReadsText } from "./repository-layout-source-classification.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import { repositoryScanFingerprintHolds } from "./scan-fingerprint.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { scannedBytesCheck } from "./scanned-bytes.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { StoredDocumentFacts } from "./stored-document-facts.js";
import type {
  RepositoryKnowledgeScan,
  RepositoryKnowledgeScanOptions,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/**
 * Whether a plan reads this file's text from the scan although its facts are kept: an instruction,
 * a file of an agent's artifacts, or a document whose place follows its text. The one plan that
 * asks any other file reads it itself, and only when a document moves
 * (`repository-layout-references.ts`). Without a readable layout every document's text is held.
 */
function readByPlans(path: string, taxonomy: DecisionTaxonomy | null): boolean {
  return (
    repositorySourceKindForPath(path) === "instruction" ||
    repositoryAgentArtifactForPath(path) !== undefined ||
    (taxonomy === null ? documentPath.test(path) : layoutReadsText(path, taxonomy))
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
 * own there, so one edit costs the reading and the parse of one file (ADR-1058). What the plans and
 * the lint ask of an unchanged document comes from its kept facts (ADR-1081), so they are given
 * `documentFacts` with the scan.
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
  const [input, { taxonomy }] = await Promise.all([
    configuredScanInput(root, options),
    loadDocumentLayoutContract(root),
  ]);
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const kept = new StoredDocumentFacts(await store.read("document-facts"));
    const { scan, unstoredScanCaches } = await scanKeepingFileCaches(
      input,
      store,
      new RepositoryScanObservations(Date.now),
      (path, contentHash) => readByPlans(path, taxonomy) || kept.needsText(path, contentHash),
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
 * The snapshot ID that the configured scan of a repository has, from the same caches. An ID names
 * bytes by their hashes, so no unchanged file is read, documents included (ADR-1107). Hooks and the
 * resident ask for it with nobody to tell, so only the record of a cache that was not stored says
 * so (ADR-0838).
 */
export async function snapshotConfiguredKeepingFiles(
  repositoryRoot: string,
): Promise<CheckedKnowledgeSnapshot> {
  const root = resolve(repositoryRoot);
  const input = await configuredScanInput(root, {});
  const store = new PreparationCacheStore(root, Date.now);
  return settlingStoppedPreparation({ root, store }, async () => {
    const { scan, fingerprint } = await scanKeepingFileCaches(
      input,
      store,
      new RepositoryScanObservations(Date.now),
      () => false,
    );
    return {
      snapshotId: scan.snapshotId,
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
