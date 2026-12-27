// ADR-0895: why a result was sent back with `lervo work return`. The turn's words reached its worker
// once, and none of them stayed: nothing said which of them was the reason. `--reason <text>` says it,
// the call to the worker carries it, and it becomes the worker's lesson as a review's reason does.
import type { WorkAgent, WorkLedger } from "@lervo/repository-knowledge";

import { returnReasonOf, WorkUsageError, type WorkValues } from "./work-command-arguments.js";
import { keepMoveWords, type MoveWordsInput } from "./work-move-words.js";

/**
 * The reason a `return` gives, checked before anything changes: a return that sends a result back
 * needs one, unless it names a commit, which asks the worker to look again at that fix; a return on
 * a question takes none, since its words are the answer. A record that is not open, or not the
 * caller's to send back, is left to the move, which refuses it.
 */
export function reasonOfReturn(
  ledger: WorkLedger,
  itemId: string,
  by: WorkAgent,
  values: Pick<WorkValues, "reason" | "commit">,
): string | null {
  const record = ledger.records.get(itemId);
  const text = values.reason === undefined ? null : returnReasonOf(values.reason);
  if (record === undefined || record.state !== "open") return text;
  if (ledger.questions.has(itemId) || record.question) {
    if (text === null) return null;
    throw new WorkUsageError("--reason goes with a return that sends work back, not a question.");
  }
  const own = record.worker.kind === "agent" && record.worker.agentId === by.agentId;
  if (text === null && values.commit === undefined && record.result !== null && !own)
    throw new WorkUsageError(
      `Say why ${itemId}'s result goes back with --reason <text>: what is wrong and what would fix it. Its worker reads it with the record and keeps it as a lesson.`,
    );
  return text;
}

/** The record a return's reason goes with: the one it gives back. */
export const returnRecords = (move: MoveWordsInput["move"]): string[] => [move.itemId];

/**
 * Keeps the reason with the returned record, for the call to whoever the return gives it to. A miss
 * never undoes the return: it comes back as the line that tells the sender; empty when it was kept.
 */
export async function keepReturnReason(
  reason: string,
  input: MoveWordsInput,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const words = { kind: "reason", text: reason } as const;
  const missed = await keepMoveWords(returnRecords(input.move), input, words, environment);
  return missed === null
    ? ""
    : `The work went back, but its reason was not kept for its worker (${missed}). Tell them with an @mention: ${reason}`;
}
