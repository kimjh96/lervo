import type { EarlierOwnerTurn } from "@lervo/repository-knowledge";
import {
  semanticResolutionFailureDecision,
  type DurableInstructionIntent,
  type GroundingWorkflowDescriptor,
} from "@lervo/request-grounding";

import { GroundProductionRequestError } from "./semantic-grounding.js";
import type { CliServices } from "./types.js";

const instructionIntakeWorkflows: GroundingWorkflowDescriptor[] = [
  {
    workflowId: "knowledge.instruction.intake",
    supportedIntents: ["change", "continue"],
    supportedDispositions: ["execute"],
    effectIds: ["repository.change"],
    requiredSourceClasses: ["repository_state"],
    authority: "repository_write",
    allowedCapabilityIds: [],
    crossProviderAllowed: false,
  },
];

/**
 * Explicit intake runs outside any hook, so its bound covers measured provider latency: Claude
 * and Codex took 8 to 20 seconds for one durable-instruction proposal, and the former 10-second
 * bound turned most real requests into `semantic_resolution_failed`.
 */
export const DURABLE_INSTRUCTION_GROUNDING_TIMEOUT_MS = 120_000;

const failedInstruction: DurableInstructionIntent = {
  disposition: "none",
  speechAct: "other",
  authority: "inferred",
  durability: "unspecified",
  operation: "none",
  scope: { kind: "unspecified", paths: [] },
  title: null,
  statement: null,
  exceptions: [],
  risk: "unknown",
  conflict: "unknown",
  confidence: "low",
  reasonIds: ["semantic_resolution_failed"],
};

const PRIOR_TURN_BYTES = 2_048;

/** The end of a text within the grounding contract's 2 KiB bound for one prior turn. */
function priorTurnTail(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= PRIOR_TURN_BYTES) return text;
  let start = bytes.byteLength - PRIOR_TURN_BYTES;
  while (start < bytes.byteLength && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString("utf8");
}

/** One prior turn, or none when there is no text. */
const priorTurn = (role: "user" | "assistant", text: string | null | undefined) =>
  text == null || text.trim() === "" ? [] : [{ role, text: priorTurnTail(text) }];

/** What the grounding is told when its previous restatement of the owner's words was refused. */
function refusalNote(reasonIds: readonly string[]): string {
  const reasons = reasonIds.length === 0 ? "no reason given" : reasonIds.join(", ");
  return `Lervo: the owner's words in this request were grounded as a repository rule, and an independent check refused that restatement (${reasons}). They are still that rule: restate it again, with only what the owner said and no obligation, step, or actor the owner did not state.`;
}

export async function groundDurableInstructionRequest(input: {
  request: string;
  /** ADR-0953: what the owner said before these words in the same conversation, oldest first. */
  earlierTurns?: readonly EarlierOwnerTurn[];
  /** The agent reply the owner's words answered, when the request is the owner's words. */
  precedingAgentTurn?: string | null;
  /** ADR-0938: what Lervo adds beside the words of a rule they correct; each note's end is kept. */
  notes?: readonly string[];
  /** Why the independent check refused the previous restatement of the same words. */
  refusedFor?: readonly string[];
  provider: "codex" | "claude";
  currentWorkstream: {
    workstreamId: string;
    revision: number;
    context?: string;
  } | null;
  semanticCatalog: unknown;
  services: Pick<CliServices, "groundProductionRequest">;
}) {
  try {
    const grounded = await input.services.groundProductionRequest({
      request: input.request,
      provider: input.provider,
      resolutionContext: {
        priorTurns: [
          ...(input.earlierTurns ?? []).flatMap((turn) => [
            ...priorTurn("assistant", turn.precedingAgentTurn),
            ...priorTurn("user", turn.ownerTurn),
          ]),
          ...priorTurn("assistant", input.precedingAgentTurn),
          ...(input.notes ?? []).flatMap((note) => priorTurn("assistant", note)),
          ...(input.refusedFor === undefined
            ? []
            : priorTurn("assistant", refusalNote(input.refusedFor))),
        ],
        currentWorkstream: input.currentWorkstream,
        pendingAuthorityIds: [],
        repositoryCondition: "current",
      },
      grantedAuthorities: ["read", "repository_write"],
      workflows: instructionIntakeWorkflows,
      semanticCatalog: input.semanticCatalog,
      timeoutMs: DURABLE_INSTRUCTION_GROUNDING_TIMEOUT_MS,
    });
    return {
      ...grounded.decision,
      failed: false,
      ambiguityReasons: grounded.proposal.ambiguityReasons,
      resolverResultDigest: grounded.proposal.resolver.resultDigest,
      durableInstruction: grounded.proposal.durableInstruction,
    };
  } catch (error) {
    if (!(error instanceof GroundProductionRequestError)) throw error;
    return {
      ...semanticResolutionFailureDecision(),
      failed: true,
      ambiguityReasons: error.reasonIds,
      resolverResultDigest: `sha256:${"0".repeat(64)}`,
      durableInstruction: { ...failedInstruction, reasonIds: error.reasonIds },
    };
  }
}
