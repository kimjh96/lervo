import { inOneOrder } from "@lervo/name-order-contract";
import { openExistingProjectStorage } from "@lervo/project-storage";
import {
  collectExecutionEventSourcePages,
  collectVerificationResultSources,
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
