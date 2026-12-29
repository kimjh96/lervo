import { openProjectStorage } from "@lervo/project-storage";
import {
  createDurableInstructionCandidate,
  durableInstructionCatalogDigest,
  storeDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
  type DurableInstructionPlan,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  clearHeldOwnerRule,
  requestKnowledgeResidentCycle,
  instructionCandidateApplyAuthority,
  readStoreInstructionPlanning,
  recordCorrectedRuleSource,
  recordRuleSource,
  restatedWordsOf,
  ruleSourceCheck,
  type RuleSourceCheck,
} from "@lervo/repository-knowledge-runtime";

import { applyDurableInstructionCandidate } from "./durable-instruction-apply.js";
import { ownerSaidAt } from "./durable-instruction-fidelity.js";
import { heldAfterApply } from "./durable-instruction-held-check.js";
import { ruleStaysAsItIs, settleCurrentRule } from "./durable-instruction-intake-current.js";
import {
  groundPlanAndCheck,
  type DurableInstructionIntakeInput,
  type IntakeAttemptContext,
} from "./durable-instruction-intake-attempt.js";
import {
  EMPTY_INTAKE_RESULT,
  PLACEMENT_MARK_UNKEPT_REASON,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake-outcomes.js";
import { inspectInstructionCatalog } from "./instruction-catalog.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import {
  intakeEnforcementReport,
  placeIntakeRuleEnforcement,
} from "./durable-instruction-enforcement.js";
import { checkHeldUntilSettled, intakeSameWordsLook } from "./durable-instruction-same-words.js";
import { intakeScopeReport, placeIntakeRuleScope } from "./durable-instruction-scope.js";
import { recordedCurrentWorkstream } from "./workstream-first-history.js";

export {
  refusedDurableInstruction,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake-outcomes.js";

export function catalogDigest(
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>,
): string {
  return durableInstructionCatalogDigest(catalog.semanticCatalog.canonicalInstructions.entries);
}

/**
 * ADR-0561: an explicit owner rule is always stored and applied. Its risk, operation, conflict,
 * confidence, and scope are classification only; the one check is that the stored text matches
 * what the owner said: `owner`, never the request an agent wrote. Nothing returns to the owner for
 * review.
 */
export async function intakeDurableInstruction(
  input: DurableInstructionIntakeInput,
): Promise<DurableInstructionIntakeResult> {
  const supplementalSources = await collectLocalKnowledgeSources(input.repositoryRoot);
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: input.repositoryRoot,
    supplementalSources,
  });
  const storage = await openProjectStorage(input.repositoryRoot);
  let candidate: DurableInstructionCandidateInspection;
  let stored: DurableInstructionIntakeResult;
  let placement: Awaited<ReturnType<typeof placeIntakeRuleScope>>;
  let enforcement: Awaited<ReturnType<typeof placeIntakeRuleEnforcement>>;
  let appliesHere: boolean;
  try {
    const currentWorkstream = await recordedCurrentWorkstream(storage);
    // An agent's request is never the owner's words, so the rule is classified and written from
    // the sentences it quotes, with the reply they answered (pli_63203b82). An agent's report of
    // them ("the owner wants …") was refused as a description, and its rewording carried into the
    // rule. A person at a terminal states the rule as the request itself.
    const quoted = input.owner.quotes.length > 0;
    // ADR-0687: once the store holds the owner rules, the statement is planned against them.
    const store = await readStoreInstructionPlanning(input.repositoryRoot);
    const context: IntakeAttemptContext = {
      input,
      catalog,
      projectId: storage.manifest.projectId,
      store,
      currentWorkstream:
        currentWorkstream === null
          ? null
          : { workstreamId: currentWorkstream.workstreamId, revision: currentWorkstream.revision },
      quoted,
    };
    let step = await groundPlanAndCheck(context, null);
    if ("refused" in step) step = await groundPlanAndCheck(context, step.refused);
    if ("result" in step) return step.result;
    if ("refused" in step) throw new Error("A restated owner rule is checked at most twice.");
    const { proposed, fidelity, laterRules } = step;
    const { corrects } = input.owner;
    if (await ruleStaysAsItIs(input, step.plan, store))
      return await settleCurrentRule(input, {
        ...step,
        verdict: fidelity.verdict,
        store,
        stored: storedResult(step.plan, fidelity.fidelity),
      });
    const look = intakeSameWordsLook(input, step);
    const looked = await look({ instruction: step.instruction, plan: step.plan });
    if ("result" in looked) return looked.result;
    // ADR-0732: derived before the candidate is stored, so its calls never run while the candidate
    // waits in the apply queue, and only where this command applies the rule itself.
    appliesHere =
      (await instructionCandidateApplyAuthority(input.repositoryRoot)).status !== "owner_elsewhere";
    placement = await placeIntakeRuleScope({
      applies: appliesHere,
      repositoryRoot: input.repositoryRoot,
      provider: input.provider,
      plan: looked.planned.plan,
      now: input.now,
      ask: input.services.askKnowledgeRuleScope,
    });
    // ADR-0743: where the rule is enforced, derived the same way and stored in the same version,
    // covering each action of the scope just derived (ADR-0852).
    enforcement = await placeIntakeRuleEnforcement({
      applies: appliesHere,
      ...(placement?.status === "placed" ? { actions: placement.write.scope.actions } : {}),
      repositoryRoot: input.repositoryRoot,
      provider: input.provider,
      plan: looked.planned.plan,
      now: input.now,
      ask: input.services.askKnowledgeRuleScope,
    });
    // ADR-0782: each held rule is judged with this one; the candidate carries what supersedes it.
    const settled = await checkHeldUntilSettled(input, looked.planned, look);
    if ("result" in settled) return settled.result;
    const { held } = settled;
    const { instruction, plan } = settled.planned;
    stored = { ...storedResult(plan, fidelity.fidelity), heldReplacementKept: held.kept };
    candidate = await storeDurableInstructionCandidate({
      repositoryRoot: input.repositoryRoot,
      candidate: createDurableInstructionCandidate({
        plan,
        provider: input.provider,
        sourceSnapshotId: catalog.sourceSnapshotId,
        instruction,
        now: input.now,
        instructionCatalogDigest: catalogDigest(catalog),
        checkedSupersedes: held.supersedes,
        checkedReplacedParts: held.replacedParts,
        checkedKept: held.kept,
        ...(corrects === undefined
          ? {}
          : {
              restates: corrects.path,
              restatedWords: restatedWordsOf(ownerSaidAt(input.owner), laterRules),
            }),
      }),
    });
    await recordIntakeSource(
      input,
      candidate.ruleId,
      instruction,
      ruleSourceCheck("registered", fidelity.verdict, input.now),
    );
    // Only now is the rule kept elsewhere; a held item cleared before it could be lost with it.
    await clearHeldOwnerRule(input.repositoryRoot, proposed);
  } finally {
    await storage.close();
  }
  // ADR-0606: a candidate the command cannot apply here waits for the resident, which is asked to
  // look only after this command's own apply, so it never takes the candidate without its scope.
  const result = appliesHere
    ? await applyHere(input, stored, candidate, { scope: placement, enforcement })
    : {
        ...stored,
        candidate,
        scope: intakeScopeReport(placement, null),
        enforcement: intakeEnforcementReport(enforcement, null),
      };
  await requestKnowledgeResidentCycle(input.repositoryRoot);
  return result;
}

/** What intake reports of a rule it stores as `plan` has it. */
function storedResult(
  plan: DurableInstructionPlan,
  fidelity: DurableInstructionIntakeResult["fidelity"],
): DurableInstructionIntakeResult {
  return {
    ...EMPTY_INTAKE_RESULT,
    status: "stored",
    planId: plan.planId,
    reasonIds: plan.reasonIds,
    ruleId: plan.ruleId,
    targetPath: plan.targetPath,
    replacedPaths: plan.replacedPaths,
    heldReplacementPaths: plan.heldReplacementPaths,
    fidelity,
  };
}

/** Keeps who said the stored rule: the words given now, or those of the rule it corrects. */
async function recordIntakeSource(
  input: DurableInstructionIntakeInput,
  ruleId: string,
  instruction: GroundedDurableInstruction,
  check: RuleSourceCheck,
): Promise<void> {
  const rule = {
    ruleId,
    statement: instruction.statement ?? "",
    exceptions: instruction.exceptions,
    citedSections: (input.cited ?? []).map(({ path, heading, contentHash }) => ({
      path,
      heading,
      contentHash,
    })),
    check,
    now: input.now,
  };
  const { corrects, turns, quotes } = input.owner;
  await (corrects === undefined
    ? recordRuleSource(input.repositoryRoot, { ...rule, turns, quotes })
    : recordCorrectedRuleSource(input.repositoryRoot, { ...rule, corrected: corrects.source }));
}

/** Applies the stored candidate in this command, with the scope and enforcement intake derived. */
async function applyHere(
  input: { repositoryRoot: string; now: Date },
  stored: DurableInstructionIntakeResult,
  candidate: DurableInstructionCandidateInspection,
  placed: {
    scope: Awaited<ReturnType<typeof placeIntakeRuleScope>>;
    enforcement: Awaited<ReturnType<typeof placeIntakeRuleEnforcement>>;
  },
): Promise<DurableInstructionIntakeResult> {
  const { scope: placement, enforcement } = placed;
  try {
    const applied = await applyDurableInstructionCandidate({
      repositoryRoot: input.repositoryRoot,
      candidateId: candidate.candidateId,
      now: input.now,
      ...(placement?.status === "placed" ? { scope: placement.write } : {}),
      ...(enforcement?.status === "placed" ? { enforcement: enforcement.enforcement } : {}),
    });
    // ADR-0938: the rules changed since the plan, so the correction settled without a rule.
    if (applied.status === "not_applied")
      return {
        ...EMPTY_INTAKE_RESULT,
        status: "not_stored",
        reasonIds: [...stored.reasonIds, ...(applied.reasonId ? [applied.reasonId] : [])],
        laterRules: applied.laterRules ?? [],
      };
    return {
      ...stored,
      status: applied.status,
      planId: applied.planId,
      replacedPaths: applied.replacedPaths,
      partlyReplacedPaths: applied.partlyReplacedPaths ?? [],
      heldReplacementPaths: applied.heldReplacementPaths,
      heldReplacementKept: heldAfterApply(stored.heldReplacementKept, applied),
      returnedParts: applied.returnedParts ?? [],
      commitHash: applied.commitHash,
      scope: intakeScopeReport(
        placement,
        applied.scopeTakenBack === true ? "scope_taken_back" : (applied.scopePlaced ?? false),
      ),
      enforcement: intakeEnforcementReport(enforcement, applied.enforcementPlaced ?? false),
      ...(applied.placementMarkUnkept === undefined
        ? {}
        : { reasonIds: [...stored.reasonIds, PLACEMENT_MARK_UNKEPT_REASON] }),
    };
  } catch {
    // The stored candidate stays; the resident's next cycle applies it and derives its scope.
    return {
      ...stored,
      candidate,
      reasonIds: [...stored.reasonIds, "apply_deferred"],
      scope: intakeScopeReport(placement, null),
      enforcement: intakeEnforcementReport(enforcement, null),
    };
  }
}
