import { pruneExpiredAgentTurns } from "./instruction-capture-agent-turn.js";
import { pruneLeftPrivateWrites } from "./private-file-replace.js";

/**
 * Removes the private files whose time has passed: agent-turn slots and what killed writes left.
 * Each runs even when the other fails, and the first failure is thrown for the step that ran them.
 */
export async function runPrivateCleanup(root: string, now: Date): Promise<void> {
  const ended = await Promise.allSettled([
    pruneExpiredAgentTurns(root, now),
    pruneLeftPrivateWrites(root, now),
  ]);
  for (const each of ended) if (each.status === "rejected") throw each.reason;
}
