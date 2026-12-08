// A problem verdict's reason, kept per record (pli_58e7f215). A turn's words go with every record
// the turn reached, so two `done --problem` in one turn sent both workers the same unrelated words,
// and each verdict's own reason reached no worker. `done --problem <reason>` keeps the reason with
// each record its move calls for the problem, and the call to that record's worker carries it.
import type { WorkAgent, WorkLedger, WorkMove } from "@lervo/repository-knowledge";

import { problemReasonOf } from "./work-command-arguments.js";
import { keepMoveWords } from "./work-move-words.js";
import { readWorkWords, type WorkExchange } from "./work-words-store.js";

/** The records a problem verdict's move changed: the review it ended, and each it calls back. */
export function problemRecords(move: Extract<WorkMove, { ok: true }>): string[] {
  const called = move.events.flatMap((event) =>
    event.type === "plan.work.changed" && event.payload.cause === "problem"
      ? [event.payload.record.itemId]
      : [],
  );
  return [...new Set([move.itemId, ...called])];
}

/**
 * Keeps the `--problem` reason with each record the move changed for the problem, at the revision
 * the move left it; nothing without one. A miss never undoes the verdict: it comes back as the line
 * that tells the reviewer what was not kept; empty when it was kept.
 */
export async function keepProblemReason(
  problem: string | undefined,
  input: {
    readonly ledger: WorkLedger;
    readonly move: Extract<WorkMove, { ok: true }>;
    readonly by: WorkAgent;
    readonly at: string;
  },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (problem === undefined || input.move.events.length === 0) return "";
  const reason = problemReasonOf(problem);
  const missed = await keepMoveWords(
    problemRecords(input.move),
    input,
    "reason",
    reason,
    environment,
  );
  return missed === null
    ? ""
    : `The verdict was written, but its reason was not kept for its worker (${missed}). Tell them with an @mention: ${reason}`;
}

/** The room's port: the reasons kept with a record, from this host's words. */
export const readProblemReasons = (itemId: string): Promise<WorkExchange[]> =>
  readWorkWords(itemId);
