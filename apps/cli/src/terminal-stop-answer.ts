import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";

import type { CliIo } from "./types.js";

/** The `Stop` answer: no answer, or a block with its reason, which the provider gives the model. */
export function stopAnswer(blockReason: string | null): string {
  return blockReason === null
    ? HOOK_NO_ANSWER
    : `${JSON.stringify({ decision: "block", reason: blockReason })}\n`;
}

/**
 * Answers a `Stop` once `blockReason` is in. A served hook hands the waiting answer on and ends,
 * so the turn judgment it waits for holds no slot (ADR-0799); a hook in its own process prints it.
 */
export async function answerStop(io: CliIo, blockReason: Promise<string | null>): Promise<void> {
  const answer = blockReason.then(stopAnswer);
  if (io.answer !== undefined) return io.answer(answer);
  io.stdout(await answer);
}
