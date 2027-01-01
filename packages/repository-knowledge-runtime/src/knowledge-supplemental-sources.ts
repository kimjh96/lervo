import { inOneOrder } from "@lervo/name-order-contract";
import { openExistingProjectStorage } from "@lervo/project-storage";
import {
  type CitedEvidenceReads,
  collectExecutionEventSourcePages,
  collectVerificationResultSources,
  heldByEvidenceIndex,
  loadRepositoryKnowledgePolicy,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { loadVerificationSuiteIfPresent } from "@lervo/verification";

/**
 * Verification results and execution event pages the repository knowledge scan reads beside files.
 * A project with no store yet recorded neither, and reading it makes no store.
 */
export async function collectLocalKnowledgeSources(
  repositoryRoot: string,
): Promise<RepositorySupplementalSource[]> {
  const storage = await openExistingProjectStorage(repositoryRoot);
  if (storage === null) return [];
  try {
    const policy = await loadRepositoryKnowledgePolicy(repositoryRoot);
    const verificationSources = await collectVerificationResultSources({
      events: storage.events,
      artifacts: storage.artifacts,
      loadSuite: (suiteId) => loadVerificationSuiteIfPresent(repositoryRoot, suiteId),
    });
    return [
      ...verificationSources,
      ...collectExecutionEventSourcePages({
        events: storage.events,
        limits: policy.limits,
        anchorRoot: repositoryRoot,
      }).flat(),
    ].sort((left, right) => inOneOrder(left.path, right.path));
  } finally {
    await storage.close();
  }
}

/**
 * The same evidence for a reader that only asks whether cited units are there, such as
 * `lervo knowledge lint`: answered from the index beside the carried window, which reads what was
 * recorded since the last ask, and collected whole only when that index cannot answer (ADR-1199).
 */
export function citedLocalEvidence(repositoryRoot: string): CitedEvidenceReads {
  return {
    held: async (asked, project) => {
      const storage = await openExistingProjectStorage(repositoryRoot);
      if (storage === null) return { versionIds: new Set(), unitIds: new Set() };
      try {
        return await heldByEvidenceIndex({
          root: repositoryRoot,
          project,
          events: storage.events,
          artifacts: storage.artifacts,
          loadSuite: (suiteId) => loadVerificationSuiteIfPresent(repositoryRoot, suiteId),
          asked,
        });
      } finally {
        await storage.close();
      }
    },
    collect: () => collectLocalKnowledgeSources(repositoryRoot),
  };
}
