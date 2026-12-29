// One attempt at an owner rule: ground the words, plan the rule, and check its text against them.
// It stores nothing but a held or queued rule; storing and applying belong to
// durable-instruction-intake.ts.
import {
  catalogRuleTexts,
  citedSectionsGroundingRequest,
  createDurableInstructionPlan,
  generatedRuleReader,
  sha256,
  wholeReplacedRuleTexts,
  type CitedSectionText,
  type GroundedDurableInstruction,
  RULE_TEXT_INVALID,
} from "@lervo/repository-knowledge";
import {
  type PlannedWords,
  planWordsSaidNow,
  proposedOwnerRule,
  type ProposedOwnerRule,
  readStoreInstructionPlanning,
  RESTATES_INACTIVE_RULE,
  ruleOutOfForce,
  storePlanReaders,
} from "@lervo/repository-knowledge-runtime";

import {
  correctingInstruction,
  correctionNotes,
  correctionStop,
} from "./durable-instruction-correction.js";
import {
  checkFidelity,
  laterRuleTexts,
  ownerSaidAt,
  restateAgain,
  ruleText,
  type RefusedRestatement,
} from "./durable-instruction-fidelity.js";
import { groundDurableInstructionRequest } from "./durable-instruction-grounding.js";
import {
  EMPTY_INTAKE_RESULT,
  holdRefused,
  holdUnconfirmed,
  laterWordsKept,
  queueForBackground,
  stoppedCorrection,
} from "./durable-instruction-intake-outcomes.js";
import type { OwnerRuleWords } from "./durable-instruction-owner-words.js";
import type { inspectInstructionCatalog } from "./instruction-catalog.js";
import type { CliServices } from "./types.js";

type IntakeServices = Pick<
  CliServices,
  "groundProductionRequest" | "crossCheckDurableInstruction"
> &
  Partial<Pick<CliServices, "askKnowledgeRuleScope">>;

export interface DurableInstructionIntakeInput {
  repositoryRoot: string;
  provider: "codex" | "claude";
  request: string;
  /** The owner's own words the rule must match. */
  owner: OwnerRuleWords;
  /** ADR-0809: canonical document sections the owner's words adopt, read from the repository. */
  cited?: readonly CitedSectionText[];
  now: Date;
  services: IntakeServices;
}

/** What one grounding of the rule needs, the same for both attempts. */
export interface IntakeAttemptContext {
  input: DurableInstructionIntakeInput;
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>;
  projectId: string;
  store: Awaited<ReturnType<typeof readStoreInstructionPlanning>>;
  currentWorkstream: { workstreamId: string; revision: number } | null;
  quoted: boolean;
}

/** Plans the rule of one attempt: first against the rules as it began, then as they are now. */
function attemptPlans(
  { input, projectId, store }: IntakeAttemptContext,
  resolverResultDigest: string,
) {
  const { repositoryRoot, owner } = input;
  const { corrects } = owner;
  const plan = (
    instruction: GroundedDurableInstruction,
    rules: IntakeAttemptContext["store"],
    words: PlannedWords,
  ) =>
    createDurableInstructionPlan({
      repositoryRoot,
      projectId,
      requestDigest: sha256(input.request),
      resolverResultDigest,
      instruction,
      ...(corrects === undefined ? {} : { restates: corrects.path }),
      // A rule out of force, or one with sentences that are over, plans as ready when the owner
      // states it, so it is stored whole again, not current.
      ...storePlanReaders(rules, words),
    });
  return {
    first: (instruction: GroundedDurableInstruction) =>
      corrects === undefined
        ? planWordsSaidNow({
            repositoryRoot,
            store,
            saidAt: async () => ownerSaidAt(owner),
            plan: (words) => plan(instruction, store, words),
          })
        : plan(instruction, store, "said_before"),
    again: async (instruction: GroundedDurableInstruction) =>
      plan(
        instruction,
        await readStoreInstructionPlanning(repositoryRoot),
        corrects === undefined ? "said_now" : "said_before",
      ),
  };
}

/**
 * Grounds, plans, and checks the rule once: either a final result, what to store, or the check's
 * reasons for one more grounding of the owner's words.
 */
export async function groundPlanAndCheck(
  ctx: IntakeAttemptContext,
  refused: RefusedRestatement | null,
) {
  const { input, catalog, store, currentWorkstream, quoted } = ctx;
  const refusedFor = refused?.refusedFor ?? null;
  const cited = input.cited ?? [];
  const { corrects } = input.owner;
  const grounding = await groundDurableInstructionRequest({
    // ADR-0809: the rule is what the owner's words and the sections they adopt state together.
    request: citedSectionsGroundingRequest(
      quoted ? input.owner.quotes.join("\n") : input.request,
      cited,
    ),
    ...(quoted
      ? {
          earlierTurns: input.owner.earlierTurns,
          precedingAgentTurn: input.owner.precedingAgentTurn,
        }
      : {}),
    ...(corrects === undefined ? {} : { notes: correctionNotes(corrects, input.request) }),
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
  const instruction =
    corrects === undefined
      ? grounding.durableInstruction
      : correctingInstruction(grounding.durableInstruction, corrects);
  const { title, statement } = instruction;
  const proposed: ProposedOwnerRule =
    title === null || statement === null ? proposedOwnerRule(input.request) : { title, statement };
  const background = async (reasonIds: string[]) => ({
    result: await queueForBackground({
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
      instruction.disposition !== "canonical" ||
      ruleText(instruction) === refused.text)
  )
    return {
      result: await holdUnconfirmed({
        ...input,
        proposed: refused.proposed,
        reasonIds: refused.reasonIds,
      }),
    };
  if (grounding.failed) return await background(instruction.reasonIds);
  const plans = attemptPlans(ctx, grounding.resolverResultDigest);
  let plan: Awaited<ReturnType<typeof createDurableInstructionPlan>>;
  try {
    plan = await plans.first(instruction);
  } catch (error) {
    // Unusable rule text is retried in the background instead of dropping the owner's rule.
    if (!(error instanceof TypeError)) throw error;
    return await background([...instruction.reasonIds, RULE_TEXT_INVALID]);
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
  const stop =
    corrects === undefined
      ? null
      : await correctionStop(plan, corrects, (path) =>
          ruleOutOfForce(input.repositoryRoot, store, path),
        );
  if (stop !== null) return { result: await stoppedCorrection({ ...input, proposed }, plan, stop) };
  // The rule ended after the owner said these words, so only newer ones put it in force again.
  if (plan.reasonIds.includes(RESTATES_INACTIVE_RULE))
    return { result: await holdUnconfirmed({ ...input, proposed, reasonIds: plan.reasonIds }) };
  const later = await laterWordsKept({ ...input, proposed }, plan);
  if (later !== null) return { result: later };
  const laterRules = await laterRuleTexts(input, catalogRuleTexts(catalog));
  const fidelity = await checkFidelity({
    provider: input.provider,
    owner: input.owner,
    instruction,
    // The corrected rule is given to the check as such, not as a rule the words mean to end.
    replaces: await wholeReplacedRuleTexts(
      plan.replacedPaths.filter((path) => path !== corrects?.path),
      store?.readRule ?? generatedRuleReader(input.repositoryRoot),
      catalogRuleTexts(catalog),
    ),
    laterRules,
    citedSections: cited,
    services: input.services,
  });
  if (!("reasonId" in fidelity))
    return {
      instruction,
      plan,
      proposed,
      fidelity,
      laterRules,
      /** Plans the checked rule again, against the rules as they are now. */
      replan: plans.again,
    };
  const reasonIds = [...plan.reasonIds, fidelity.reasonId, ...(fidelity.checkReasonIds ?? [])];
  const again = restateAgain(quoted && refused === null, fidelity, {
    text: ruleText(instruction),
    proposed,
    reasonIds,
  });
  if (again !== null) return { refused: again };
  return fidelity.reasonId === "cross_check_disagreed" ||
    fidelity.reasonId === "later_owner_words_kept"
    ? { result: await holdRefused({ ...input, proposed, reasonIds }, fidelity.laterConflicts) }
    : await background(reasonIds);
}
