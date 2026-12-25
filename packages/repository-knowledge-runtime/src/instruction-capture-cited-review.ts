// ADR-0809: the resident capture cycle's pass over owner rules whose cited canonical sections
// changed. Each judgment is one governed call of the intake cross-check, counted against the
// capture budget as one assessment, after the owner's words and the held review have had theirs.
import {
  durableInstructionCrossCheckInstruction,
  generatedRuleReader,
  parseDurableInstructionCrossCheckResponse,
  stableId,
  type DurableInstructionCatalogInspection,
  type DurableInstructionCrossCheckRequest,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCallOnAdmission,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { rejudgeCitedRules, type CitedRuleJudgment } from "./instruction-capture-cited-rejudge.js";
import {
  captureBudgetAvailable,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";
import { readStoreInstructionPlanning } from "./instruction-store-planning.js";

export const CITED_RULE_REJUDGE_STAGE = "instruction_cited_rejudge";

/**
 * Judges again the rules whose cited sections changed, while the capture budget has room. A call
 * that cannot run defers the cycle as an assessment would; one that fails leaves the rule as it was
 * for the next cycle.
 */
export async function rejudgeCitedWithinBudget(
  context: InstructionCaptureContext,
  state: InstructionCaptureState,
  now: Date,
  readCatalog: () => Promise<DurableInstructionCatalogInspection>,
): Promise<{ deferred: string | null; judgedCount: number }> {
  const root = context.storage.paths.repositoryRoot;
  if (!captureBudgetAvailable(state.budget)) return { deferred: null, judgedCount: 0 };
  const store = await readStoreInstructionPlanning(root);
  const ask = async (request: DurableInstructionCrossCheckRequest): Promise<CitedRuleJudgment> => {
    // The catalog is a whole-repository read, so it is read only once the call is admitted.
    const call = await runGovernedCaptureCallOnAdmission<never>({
      context,
      call: { runPrefix: "capturecited", turnEventPrefix: "kcit", stage: CITED_RULE_REJUDGE_STAGE },
      systemPrompt: durableInstructionCrossCheckInstruction,
      async prepare() {
        const catalog = await readCatalog();
        return {
          captureId: stableId("kcap", { citedRejudge: request }),
          catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
          sourceRevision: catalog.sourceSnapshotId,
          request: async () => request,
        };
      },
    });
    if (call.status === "deferred") return call;
    state.budget.assessmentsThisHour += 1;
    state.budget.assessmentsToday += 1;
    state.budget.tokensToday += call.status === "assessed" ? (call.usage?.totalTokens ?? 0) : 0;
    if (call.status !== "assessed") return { status: "failed" };
    try {
      return {
        status: "judged",
        ...parseDurableInstructionCrossCheckResponse(call.value, request),
      };
    } catch {
      return { status: "failed" };
    }
  };
  const pass = await rejudgeCitedRules({
    repositoryRoot: root,
    // Only a rule in force is judged; a dormant or retired one asks nothing of agents.
    readRule: store?.readTarget ?? generatedRuleReader(root),
    ask,
    canAsk: () => captureBudgetAvailable(state.budget),
    now,
  });
  return { deferred: pass.deferred, judgedCount: pass.judged.length };
}
