// ADR-0954: the message that opens a work record has no exchange of its own, so what it is about can
// stand only in what the owner wrote to the same agent before it. The writer and the independent
// check read those messages alike, or the check refuses a limit the writer was right to name.
import type { EarlierOwnerTurn } from "@lervo/repository-knowledge";

import { ownerTurnsBefore } from "./instruction-capture-owner-conversation.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { sourceTurns } from "./instruction-capture-source-turns.js";

/** What the owner wrote before the messages `capture` rests on, oldest first; none when unknown. */
export async function captureEarlierTurns(
  root: string,
  capture: QueuedInstructionCapture,
  now: Date,
): Promise<EarlierOwnerTurn[]> {
  const turns = await sourceTurns(root, capture, now);
  return ownerTurnsBefore(root, { messageIds: turns.map(({ messageId }) => messageId), now });
}
