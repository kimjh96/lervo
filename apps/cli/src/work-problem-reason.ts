// A problem verdict's reason, kept per record (pli_58e7f215). A turn's words go with every record
// the turn reached, so two `done --problem` in one turn sent both workers the same unrelated words,
// and each verdict's own reason reached no worker. `done --problem <reason>` keeps the reason with
// each record its move calls for the problem, and the call to that record's worker carries it.
import {
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";

import { problemReasonOf } from "./work-command-arguments.js";
import {
  keepWorkWords,
  readWorkWords,
  workWordsDirectory,
  type WorkExchange,
} from "./work-words-store.js";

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
  const { ledger, move, by, at } = input;
  if (problem === undefined || move.events.length === 0) return "";
  const reason = problemReasonOf(problem);
  return keepWorkWords(
    problemRecords(move),
    (itemId) => {
      const record = ledger.records.get(itemId);
      if (record === undefined) return null;
      return {
        revision: record.revision,
        cause: "problem",
        by: { agentId: by.agentId, workspaceId: by.workspaceId },
        at: ledger.changedAt.get(itemId) ?? at,
        text: reason,
        reason: true,
      };
    },
    workWordsDirectory(environment),
  ).then(
    () => "",
    (error: unknown) =>
      `The verdict was written, but its reason was not kept for its worker (${error instanceof Error ? error.message : String(error)}). Tell them with an @mention: ${reason}`,
  );
}

/** A problem's reason as a call shows it: who found it, and their words. */
export interface ProblemReason {
  readonly by: WorkAgent;
  readonly text: string;
}

/**
 * The reasons the call to `to` carries: those kept since the record's last call reached its
 * session, by anyone but `to`, oldest first.
 */
export function problemReasonsFor(
  exchanges: readonly WorkExchange[],
  called: number,
  to: WorkAgent,
): ProblemReason[] {
  return exchanges.flatMap(({ reason, revision, by, text }) => {
    const from: WorkAgent = { kind: "agent", agentId: by.agentId, workspaceId: by.workspaceId };
    return reason === true && revision > called && !sameParty(from, to) ? [{ by: from, text }] : [];
  });
}

/** The room's port: the reasons kept with a record, from this host's words. */
export const readProblemReasons = (itemId: string): Promise<WorkExchange[]> =>
  readWorkWords(itemId);
