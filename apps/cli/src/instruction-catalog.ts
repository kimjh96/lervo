import {
  scanConfiguredRepositoryKnowledge,
  type DurableInstructionCatalogInspection,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { inspectStoreAwareInstructionCatalog } from "@lervo/repository-knowledge-runtime";

export type InstructionCatalogInspection = DurableInstructionCatalogInspection;

export async function inspectInstructionCatalog(input: {
  repositoryRoot: string;
  supplementalSources: RepositorySupplementalSource[];
  preparedKnowledge?: {
    policy: RepositoryKnowledgePolicy;
    scan: RepositoryKnowledgeScan;
  };
}): Promise<InstructionCatalogInspection> {
  return inspectStoreAwareInstructionCatalog(
    input.repositoryRoot,
    input.preparedKnowledge ??
      (await scanConfiguredRepositoryKnowledge(input.repositoryRoot, {
        supplementalSources: input.supplementalSources,
      })),
  );
}
