// Which queued turns a capture cycle may assess (ADR-0467, ADR-0700), apart from how the queue
// stores them: only the owner's words, and nothing that waits only for room to be held.
import { writePrivate } from "./instruction-capture-private-file.js";
import {
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  listQueuedInstructionCaptures,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";

/**
 * Whether a cycle may assess a queued turn: only the owner's words. Those are what the app numbered
 * when the owner sent them, and a submitted rule whose quotes were found in them. A turn an earlier
 * release queued without a number may be an agent's, a program's, or a nested AI's, so it is never
 * assessed; it stays until it expires. One that waits for room to be held was assessed already.
 */
function assessable(capture: QueuedInstructionCapture): boolean {
  if (capture.waitsForRoom !== undefined) return false;
  return capture.retained === true
    ? capture.ownerVerified === true
    : capture.messageId !== undefined;
}

/** Keeps a settled rule in the queue until there is room to hold it; no model is asked again. */
export async function waitForRoomToHold(
  root: string,
  capture: QueuedInstructionCapture,
  reasonId: string,
): Promise<void> {
  await writePrivate(root, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${capture.captureId}.json`, {
    ...capture,
    waitsForRoom: reasonId,
  });
}

/** The queued turns a cycle may assess; what asks for a cycle counts only these. */
export async function listAssessableInstructionCaptures(
  root: string,
): Promise<QueuedInstructionCapture[]> {
  return (await listQueuedInstructionCaptures(root)).filter(assessable);
}
