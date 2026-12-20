import { openProjectStorage } from "@lervo/project-storage";
import {
  citedSectionsGroundingRequest,
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  catalogRuleTexts,
  generatedRuleReader,
  sha256,
  storeDurableInstructionCandidate,
  wholeReplacedRuleTexts,
  type CitedSectionText,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";
import {
  clearHeldOwnerRule,
  proposedOwnerRule,
  type ProposedOwnerRule,
  requestKnowledgeResidentCycle,
  instructionCandidateApplyAuthority,
  readStoreInstructionPlanning,
  storePlanReaders,
  recordRuleSource,
} from "@lervo/repository-knowledge-runtime";

import { applyDurableInstructionCandidate } from "./durable-instruction-apply.js";
import { checkIntakeHeldReplacements, heldAfterApply } from "./durable-instruction-held-check.js";
import {
  checkFidelity,
  laterRuleTexts,
  restateAgain,
  ruleText,
  type RefusedRestatement,
} from "./durable-instruction-fidelity.js";
import {
  EMPTY_INTAKE_RESULT,
  holdUnconfirmed,
  laterWordsKept,
  queueForBackground,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake-outcomes.js";
import type { OwnerRuleWords } from "./durable-instruction-owner-words.js";
import { groundDurableInstructionRequest } from "./durable-instruction-grounding.js";
import { inspectInstructionCatalog } from "./instruction-catalog.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import {
  intakeEnforcementReport,
  placeIntakeRuleEnforcement,
} from "./durable-instruction-enforcement.js";
import { intakeScopeReport, placeIntakeRuleScope } from "./durable-instruction-scope.js";
import type { CliServices } from "./types.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

export {
  refusedDurableInstruction,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake-outcomes.js";

/** Intake with cited sections would have gone to the background queue, which cannot keep them. */
export const CITED_SECTIONS_NOT_QUEUED = "cited_sections_not_queued";

export function catalogDigest(
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>,
): string {
  return durableInstructionCatalogDigest(catalog.semanticCatalog.canonicalInstructions.entries);
}

type IntakeServices = Pick<
  CliServices,
  "groundProductionRequest" | "crossCheckDurableInstruction"
> &
  Partial<Pick<CliServices, "askKnowledgeRuleScope">>;

/** What one grounding of the rule needs, the same for both attempts. */
interface IntakeAttemptContext {
  input: Parameters<typeof intakeDurableInstruction>[0];
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>;
  projectId: string;
  store: Awaited<ReturnType<typeof readStoreInstructionPlanning>>;
  currentWorkstream: { workstreamId: string; revision: number } | null;
  quoted: boolean;
}

/**
 * Grounds, plans, and checks the rule once: either a final result, what to store, or the check's
 * reasons for one more grounding of the owner's words.
 */
async function groundPlanAndCheck(ctx: IntakeAttemptContext, refused: RefusedRestatement | null) {
  const { input, catalog, store, currentWorkstream, quoted } = ctx;
  const refusedFor = refused?.refusedFor ?? null;
  const cited = input.cited ?? [];
  const grounding = await groundDurableInstructionRequest({
    // ADR-0809: the rule is what the owner's words and the sections they adopt state together.
    request: citedSectionsGroundingRequest(
      quoted ? input.owner.quotes.join("\n") : input.request,
      cited,
    ),
    ...(quoted ? { precedingAgentTurn: input.owner.precedingAgentTurn } : {}),
    ...(refusedFor === null ? {} : { refusedFor }),
    provider: input.provider,
    currentWorkstream:
      currentWorkstream === null
        ? null
        : {
            workstreamId: currentWorkstream.workstreamId,
            revision: currentWorkstream.revision,
          },
    semanticCatalog: catalog.semanticCatalog,
    services: input.services,
  });
  const { title, statement } = grounding.durableInstruction;
  const proposed: ProposedOwnerRule =
    title === null || statement === null ? proposedOwnerRule(input.request) : { title, statement };
  const background = async (reasonIds: string[]) => ({
    // The capture queue keeps the owner's words, not the sections they cite, so a rule that rests
    // on sections is never retried without them: the agent submits it again instead (ADR-0809).
    result:
      cited.length > 0
        ? {
            ...EMPTY_INTAKE_RESULT,
            status: "not_stored" as const,
            reasonIds: [...new Set([...reasonIds, CITED_SECTIONS_NOT_QUEUED])].sort(),
          }
        : await queueForBackground({
            ...input,
            proposed,
            reasonIds: [...new Set(reasonIds)].sort(),
          }),
  });
  // The same text again would get the same answer, and words the first grounding called a rule do
  // not stop being one on the second: either way it is held as the check refused it, never dropped.
  if (
    refused !== null &&
    (grounding.failed ||
      grounding.durableInstruction.disposition !== "canonical" ||
      ruleText(grounding.durableInstruction) === refused.text)
  )
    return {
      result: await holdUnconfirmed({
        ...input,
        proposed: refused.proposed,
        reasonIds: refused.reasonIds,
      }),
    };
  if (grounding.failed) return await background(grounding.durableInstruction.reasonIds);
  let plan: Awaited<ReturnType<typeof createDurableInstructionPlan>>;
  try {
    plan = await createDurableInstructionPlan({
      repositoryRoot: input.repositoryRoot,
      projectId: ctx.projectId,
      requestDigest: sha256(input.request),
      resolverResultDigest: grounding.resolverResultDigest,
      instruction: grounding.durableInstruction,
      // A restated inactive rule plans as ready, so it is stored and reactivated, not current.
      ...storePlanReaders(store),
    });
  } catch (error) {
    // Unusable rule text is retried in the background instead of dropping the owner's rule.
    if (!(error instanceof TypeError)) throw error;
    return await background([...grounding.durableInstruction.reasonIds, "rule_text_invalid"]);
  }
  if (plan.status === "ignored" || plan.status === "workstream")
    return {
      result: {
        ...EMPTY_INTAKE_RESULT,
        status: plan.status,
        planId: plan.planId,
        reasonIds: plan.reasonIds,
      },
    };
  if (plan.status === "ungrounded") return await background(plan.reasonIds);
  const later = await laterWordsKept({ ...input, proposed }, plan);
  if (later !== null) return { result: later };
  const fidelity = await checkFidelity({
    provider: input.provider,
    owner: input.owner,
    instruction: grounding.durableInstruction,
    replaces: await wholeReplacedRuleTexts(
      plan.replacedPaths,
      store?.readRule ?? generatedRuleReader(input.repositoryRoot),
      catalogRuleTexts(catalog),
    ),
    laterRules: await laterRuleTexts(input, catalogRuleTexts(catalog)),
    citedSections: cited,
    services: input.services,
  });
  if (!("reasonId" in fidelity)) return { grounding, plan, proposed, fidelity };
  const reasonIds = [...plan.reasonIds, fidelity.reasonId, ...(fidelity.checkReasonIds ?? [])];
  const again = restateAgain(quoted && refused === null, fidelity, {
    text: ruleText(grounding.durableInstruction),
    proposed,
    reasonIds,
  });
  if (again !== null) return { refused: again };
  return fidelity.reasonId === "cross_check_disagreed" ||
    fidelity.reasonId === "later_owner_words_kept"
    ? { result: await holdUnconfirmed({ ...input, proposed, reasonIds }) }
    : await background(reasonIds);
}

/**
 * ADR-0561: an explicit owner rule is always stored and applied. Its risk, operation, conflict,
 * confidence, and scope are classification only; the one check is that the stored text matches
 * what the owner said: `owner`, never the request an agent wrote. Nothing returns to the owner for
 * review.
 */
export async function intakeDurableInstruction(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  request: string;
  /** The owner's own words the rule must match. */
  owner: OwnerRuleWords;
  /** ADR-0809: canonical document sections the owner's words adopt, read from the repository. */
  cited?: readonly CitedSectionText[];
  now: Date;
  services: IntakeServices;
}): Promise<DurableInstructionIntakeResult> {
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
    const currentWorkstream = await verifiedCurrentWorkstream(storage);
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
    const { grounding, plan, proposed, fidelity } = step;
    stored = {
      ...EMPTY_INTAKE_RESULT,
      status: "stored",
      planId: plan.planId,
      reasonIds: plan.reasonIds,
      ruleId: plan.ruleId,
      targetPath: plan.targetPath,
      replacedPaths: plan.replacedPaths,
      heldReplacementPaths: plan.heldReplacementPaths,
      fidelity: fidelity.fidelity,
    };
    if (plan.status === "current") {
      await clearHeldOwnerRule(input.repositoryRoot, proposed);
      // A rule already current runs no check: each held rule takes the reason the store recorded
      // when this text was stated (ADR-0782), else `check_not_run`.
      const recorded = (plan.ruleId === null ? undefined : store?.heldKept.get(plan.ruleId)) ?? [];
      return {
        ...stored,
        status: "current",
        heldReplacementKept: heldAfterApply(recorded, {
          heldReplacementPaths: plan.heldReplacementPaths,
        }),
      };
    }
    // ADR-0732: derived before the candidate is stored, so its calls never run while the candidate
    // waits in the apply queue, and only where this command applies the rule itself.
    appliesHere =
      (await instructionCandidateApplyAuthority(input.repositoryRoot)).status !== "owner_elsewhere";
    placement = await placeIntakeRuleScope({
      applies: appliesHere,
      repositoryRoot: input.repositoryRoot,
      provider: input.provider,
      plan,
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
      plan,
      now: input.now,
      ask: input.services.askKnowledgeRuleScope,
    });
    // ADR-0782: each held rule is judged with this one; the candidate carries what supersedes it.
    const held = await checkIntakeHeldReplacements({
      provider: input.provider,
      plan,
      readRule: store?.readRule ?? null,
      ask: input.services.askKnowledgeRuleScope,
    });
    stored = { ...stored, heldReplacementKept: held.kept };
    candidate = await storeDurableInstructionCandidate({
      repositoryRoot: input.repositoryRoot,
      candidate: createDurableInstructionCandidate({
        plan,
        provider: input.provider,
        sourceSnapshotId: catalog.sourceSnapshotId,
        instruction: grounding.durableInstruction,
        now: input.now,
        instructionCatalogDigest: catalogDigest(catalog),
        checkedSupersedes: held.supersedes,
        checkedKept: held.kept,
      }),
    });
    await recordRuleSource(input.repositoryRoot, {
      ruleId: candidate.ruleId,
      statement: grounding.durableInstruction.statement ?? "",
      exceptions: grounding.durableInstruction.exceptions,
      turns: input.owner.turns,
      quotes: input.owner.quotes,
      citedSections: (input.cited ?? []).map(({ path, heading, contentHash }) => ({
        path,
        heading,
        contentHash,
      })),
      now: input.now,
    });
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
    return {
      ...stored,
      status: applied.status,
      planId: applied.planId,
      replacedPaths: applied.replacedPaths,
      heldReplacementPaths: applied.heldReplacementPaths,
      heldReplacementKept: heldAfterApply(stored.heldReplacementKept, applied),
      commitHash: applied.commitHash,
      scope: intakeScopeReport(placement, applied.scopePlaced ?? false),
      enforcement: intakeEnforcementReport(enforcement, applied.enforcementPlaced ?? false),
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
