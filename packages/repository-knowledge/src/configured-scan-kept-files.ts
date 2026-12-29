import { resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { documentPath } from "./document-layout-snapshot.js";
import { assertNoKnowledgeMaterializationTransaction } from "./materialization-owner.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import { repositorySourceKindForPath } from "./repository-source-classification.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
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

/**
 * The configured scan of a repository for one command that inspects it and plans without applying.
 * It takes an unchanged file's units from the caches that a query and a lint keep, and stores its
 * own there, so one edit costs the reading and the parse of one file (ADR-1058).
 */
export async function scanConfiguredKeepingFiles(
  repositoryRoot: string,
  options: Pick<RepositoryKnowledgeScanOptions, "supplementalSources"> = {},
): Promise<{
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  unstoredPreparationCaches: UnstoredPreparationCache[];
}> {
  const root = resolve(repositoryRoot);
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
  const [manifest, policy, generatedPaths] = await Promise.all([
    loadProjectManifest(root),
    loadRepositoryKnowledgePolicy(root),
    recordedGeneratedKnowledgePaths(root),
  ]);
  const store = new PreparationCacheStore(root, Date.now);
  const { scan, unstoredScanCaches } = await settlingStoppedPreparation({ root, store }, () =>
    scanKeepingFileCaches(
      {
        repositoryRoot: root,
        projectId: manifest.projectId,
        policy,
        generatedPaths,
        ...(options.supplementalSources === undefined
          ? {}
          : { supplementalSources: options.supplementalSources }),
      },
      store,
      new RepositoryScanObservations(Date.now),
      readByPlans,
    ),
  );
  return { scan, unstoredPreparationCaches: unstoredScanCaches };
}
