/**
 * The `Stop` answer: `{}`, a block with its reason, which the provider gives the model, or an
 * allowed end with a `systemMessage` the provider shows (ADR-0696: unchecked waits, an unfinished
 * turn, or a gate that could not check).
 */
export function stopAnswer(
  blockReason: string | null,
  systemMessage: string | null = null,
): string {
  if (blockReason !== null)
    return `${JSON.stringify({ decision: "block", reason: blockReason })}\n`;
  return systemMessage === null ? "{}\n" : `${JSON.stringify({ systemMessage })}\n`;
}
