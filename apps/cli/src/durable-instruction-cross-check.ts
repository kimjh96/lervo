import {
  durableInstructionCrossCheckInstruction,
  durableInstructionCrossCheckRequest,
  parseDurableInstructionCrossCheckResponse,
  type CitedSectionText,
  type EarlierOwnerTurn,
  type DurableInstructionCrossCheckVerdict,
  type GroundedDurableInstruction,
  type ReplacedRuleText,
} from "@lervo/repository-knowledge";
import { noCapabilityJsonInvocationStrategy } from "@lervo/repository-knowledge-runtime";
import { createNoCapabilityProviderJsonRunner } from "@lervo/repository-knowledge-compiler";

import {
  modelCallOptions,
  readHostSelection,
  type ReadModelSelection,
} from "./model-role-routes.js";

/** Explicit intake runs outside any hook; the check gets the same bound as grounding. */
const CROSS_CHECK_TIMEOUT_MS = 120_000;

/**
 * ADR-0561 fidelity check for an explicitly submitted owner rule whose stored text is a model
 * restatement. It runs in a fresh no-capability provider session, so it shares no session or
 * conversation with the grounding call that wrote the rule. The `review` route for the provider
 * sets its model and effort (ADR-0612). Any failure is a typed rejection; the
 * caller then keeps the rule for background retry instead of storing an unchecked restatement.
 */
export async function crossCheckDurableInstruction(input: {
  provider: "codex" | "claude";
  ownerText: string;
  precedingAgentTurn?: string | null;
  /** ADR-0951: what the owner said before these words in the same conversation, oldest first. */
  earlierTurns?: readonly EarlierOwnerTurn[];
  ownerQuotes?: readonly string[];
  ownerTextOmitted?: boolean;
  replaces?: readonly ReplacedRuleText[];
  laterRules?: readonly ReplacedRuleText[];
  /** ADR-0809: canonical document sections the owner's words adopt, as the repository holds them. */
  citedSections?: readonly CitedSectionText[];
  /** ADR-0938: the rule this one corrects from the owner's words kept beside it. */
  corrects?: ReplacedRuleText;
  instruction: GroundedDurableInstruction;
  readSelection?: ReadModelSelection;
}): Promise<DurableInstructionCrossCheckVerdict> {
  const selection = await (input.readSelection ?? readHostSelection)();
  const runner = await createNoCapabilityProviderJsonRunner({
    strategy: noCapabilityJsonInvocationStrategy(input.provider),
    ...modelCallOptions(selection, "review", input.provider),
    systemPrompt: durableInstructionCrossCheckInstruction,
    timeoutMs: CROSS_CHECK_TIMEOUT_MS,
  });
  return parseDurableInstructionCrossCheckResponse(
    await runner.resolve(
      durableInstructionCrossCheckRequest({
        ownerText: input.ownerText,
        precedingAgentTurn: input.precedingAgentTurn ?? null,
        ...(input.earlierTurns === undefined ? {} : { earlierTurns: input.earlierTurns }),
        ...(input.ownerQuotes === undefined ? {} : { ownerQuotes: input.ownerQuotes }),
        ownerTextOmitted: input.ownerTextOmitted ?? false,
        replaces: input.replaces ?? [],
        ...(input.laterRules === undefined ? {} : { laterRules: input.laterRules }),
        ...(input.citedSections === undefined ? {} : { citedSections: input.citedSections }),
        ...(input.corrects === undefined ? {} : { corrects: input.corrects }),
        instruction: input.instruction,
      }),
    ),
  );
}

export type CrossCheckDurableInstruction = typeof crossCheckDurableInstruction;
