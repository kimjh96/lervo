import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { documentPath } from "./document-layout-snapshot.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import { repositoryScanFingerprintHolds } from "./scan-fingerprint.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { StoredDocumentFacts } from "./stored-document-facts.js";
import type {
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
    const hashes = new Map(scan.sources.map((source) => [source.path, source.contentHash]));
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
            (path) => hashes.get(path) ?? null,
            new RepositoryScanObservations(Date.now),
          ))
        );
      },
    };
  });
}
