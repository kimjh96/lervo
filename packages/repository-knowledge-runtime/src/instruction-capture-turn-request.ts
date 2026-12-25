// What an owner-turn capture request says of the queued turn itself (ADR-0467, ADR-0702): its
// words, the agent reply before them, the record's earlier messages, what the owner wrote to the same
// agent before them (ADR-0954), and the agent they reached,
// and, for a submitted rule, the canonical sections its words point to (ADR-0809).
import {
  readCitedSections,
  type InstructionCaptureRequestInput,
} from "@lervo/repository-knowledge";

import { addressedAgentForCapture } from "./instruction-capture-agent-instruction.js";
import { captureEarlierTurns } from "./instruction-capture-earlier-turns.js";
import { exchangeRequest } from "./instruction-capture-exchange.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

export async function captureTurnRequest(
  root: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<
  Pick<
    InstructionCaptureRequestInput,
    | "surface"
    | "ownerTurn"
    | "precedingAgentTurn"
    | "earlierExchange"
    | "earlierTurns"
    | "addressedAgent"
    | "priorCrossCheckDisagreement"
    | "citedSections"
    | "restatedRule"
  >
> {
  // A section that cannot be read now holds the record when it settles; it is not asked about.
  const cited =
    capture.citedSections === undefined
      ? null
      : await readCitedSections(root, capture.citedSections);
  return {
    surface: capture.source,
    ownerTurn: capture.ownerTurn,
    precedingAgentTurn: capture.precedingAgentTurn,
    ...exchangeRequest(capture),
    earlierTurns: await captureEarlierTurns(root, capture, now),
    addressedAgent: await addressedAgentForCapture(root, capture),
    priorCrossCheckDisagreement: capture.crossCheckDisagreement ?? null,
    ...(cited?.status === "read" ? { citedSections: cited.sections } : {}),
    ...(capture.restates === undefined || capture.proposedRule === undefined
      ? {}
      : { restatedRule: capture.proposedRule }),
  };
}
