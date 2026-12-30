// Applies one ready structural plan to the checkout: the generated knowledge files, the lint before
// and after, and the event that records the generation. `lervo knowledge refresh` and
// `lervo migrate knowledge` run it for a person, and the resident's bundle refresh runs it alone.
import { openProjectStorage } from "@lervo/project-storage";
import {
  applyKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
  type KnowledgeMaterializationReceipt,
  type KnowledgeMigrationPlan,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";

import { applyGeneratedEffect } from "./generated-effect.js";
import {
  expectedInstructionBridgeTransitions,
  structuralKnowledgeLintCodes,
  validateKnowledgeStage,
} from "./knowledge-stage-lint.js";
import { recordStructuralMaterialization } from "./structural-materialization-event.js";

export type AppliedStructuralPlan = Awaited<
  ReturnType<typeof applyGeneratedEffect<KnowledgeMaterializationReceipt>>
>;

/** Throws with nothing changed when the plan no longer matches the files or its result fails lint. */
export async function applyStructuralMaterialization(input: {
  plan: KnowledgeMigrationPlan;
  supplementalSources: RepositorySupplementalSource[];
}): Promise<AppliedStructuralPlan> {
  const { plan, supplementalSources } = input;
  const { repositoryRoot } = plan;
  const before = await lintRepositoryKnowledge(repositoryRoot, { supplementalSources });
  const storage = await openProjectStorage(repositoryRoot);
  try {
    // ADR-0708: generated knowledge outputs stay in the working tree for whoever ran the command.
    return await applyGeneratedEffect({
      repositoryRoot,
      plan,
      notice: {
        effect: "knowledge_migration",
        planId: plan.planId,
        reason: "refreshed the generated repository knowledge outputs",
      },
      apply: (onWritesKept) =>
        applyKnowledgeMigrationPlan(
          plan,
          new Date(),
          async (applied) => {
            const after = await lintRepositoryKnowledge(repositoryRoot, { supplementalSources });
            const validation = validateKnowledgeStage({
              stage: "structural materialization",
              before,
              after,
              ownedErrorCodes: structuralKnowledgeLintCodes,
              expectedTransitionCodes: expectedInstructionBridgeTransitions(plan.operations),
            });
            await recordStructuralMaterialization({ storage, plan, applied, validation });
          },
          { supplementalSources, onWritesKept },
        ),
    });
  } finally {
    await storage.close();
  }
}
