// What an owner-turn capture request says of the queued turn itself (ADR-0467, ADR-0702): its
// words, the agent reply before them, the record's earlier messages, and the agent they reached.
import type { InstructionCaptureRequestInput } from "@lervo/repository-knowledge";

import { addressedAgentForCapture } from "./instruction-capture-agent-instruction.js";
import { exchangeRequest } from "./instruction-capture-exchange.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

export async function captureTurnRequest(
  root: string,
  capture: QueuedInstructionCapture,
): Promise<
  Pick<
    InstructionCaptureRequestInput,
    | "surface"
    | "ownerTurn"
    | "precedingAgentTurn"
    | "earlierExchange"
    | "addressedAgent"
    | "priorCrossCheckDisagreement"
  >
> {
  return {
    surface: capture.source,
    ownerTurn: capture.ownerTurn,
    precedingAgentTurn: capture.precedingAgentTurn,
    ...exchangeRequest(capture),
    addressedAgent: await addressedAgentForCapture(root, capture),
    priorCrossCheckDisagreement: capture.crossCheckDisagreement ?? null,
  };
}
