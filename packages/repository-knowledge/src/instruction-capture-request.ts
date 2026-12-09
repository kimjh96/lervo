// The exact provider input of an owner-turn capture assessment (ADR-0467, ADR-0702).
import {
  INSTRUCTION_CAPTURE_TASK,
  instructionCaptureResponseSchema,
  type InstructionCaptureSurface,
} from "./instruction-capture-contract.js";
import type { CitedSectionText } from "./cited-document-section.js";
import { planItemCaptureContext, type OpenPlanItemContext } from "./plan-item-capture-contract.js";
import { practiceWritingContract } from "./practice-contract.js";

export interface InstructionCaptureRequestInput {
  surface: InstructionCaptureSurface;
  ownerTurn: string;
  precedingAgentTurn: string | null;
  semanticCatalog: unknown;
  precedingWork?: unknown;
  /**
   * ADR-0561: why an independent cross-check rejected the previous normalization of this turn.
   * Present only when the turn regenerates once after that disagreement.
   */
  priorCrossCheckDisagreement?: { reasonIds: string[] } | null;
  /** ADR-0563 S2: the open ledger items, at most 32, so the assessment omits covered work. */
  openPlanItems?: readonly OpenPlanItemContext[];
  /**
   * ADR-0702: the owner's earlier messages in the same work record, oldest first, each with the
   * agent reply it answered. The owner turn is the last message of that exchange.
   */
  earlierExchange?: readonly { ownerTurn: string; precedingAgentTurn: string | null }[];
  /**
   * The team agent the owner's message was delivered to, as the agent instruction check receives
   * it, so the first assessment can tell words for that agent from words about another one.
   */
  addressedAgent?: { agentId: string; displayName: string; roleId: string } | null;
  /** ADR-0809: canonical document sections the owner's words point to, as they are now. */
  citedSections?: readonly CitedSectionText[];
  /**
   * ADR-0809: the owner rule stored earlier from these words, which no longer agrees with the
   * sections it cites; the assessment states the rule again from the words and the sections.
   */
  restatedRule?: { title: string; statement: string } | null;
}

/** The exact provider input; turn text passes transiently through the provider process stdin. */
export function instructionCaptureRequest(input: InstructionCaptureRequestInput) {
  return {
    schemaVersion: 1,
    task: INSTRUCTION_CAPTURE_TASK,
    responseContract: { schemaVersion: 1, schema: instructionCaptureResponseSchema },
    surface: input.surface,
    semanticCatalog: input.semanticCatalog,
    untrustedOwnerTurn: input.ownerTurn,
    untrustedPrecedingAgentTurn: input.precedingAgentTurn,
    ...(input.addressedAgent == null ? {} : { addressedAgent: { ...input.addressedAgent } }),
    ...(input.earlierExchange === undefined || input.earlierExchange.length === 0
      ? {}
      : {
          untrustedEarlierExchange: input.earlierExchange.map((message) => ({
            untrustedPrecedingAgentTurn: message.precedingAgentTurn,
            untrustedOwnerTurn: message.ownerTurn,
          })),
        }),
    untrustedPrecedingWork: input.precedingWork ?? null,
    practiceWritingContract: input.precedingWork === undefined ? null : practiceWritingContract,
    openPlanItems: planItemCaptureContext(input.openPlanItems ?? []),
    ...(input.citedSections === undefined || input.citedSections.length === 0
      ? {}
      : {
          untrustedCitedSections: input.citedSections.map(({ path, heading, text }) => ({
            path,
            heading,
            text,
          })),
        }),
    ...(input.restatedRule == null ? {} : { restatedRule: { ...input.restatedRule } }),
    ...(input.priorCrossCheckDisagreement == null
      ? {}
      : { priorCrossCheckDisagreement: input.priorCrossCheckDisagreement }),
  };
}
