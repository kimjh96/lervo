// A move's own words, kept per record apart from its turn's words: a problem's reason
// (pli_58e7f215) and an answer (pli_d1c21572). Each is kept with every record the move changed, at
// the revision the move left it, and the call to that record's worker carries it once.
import { sameParty, type WorkAgent, type WorkMove } from "@lervo/repository-knowledge";

import { keepWorkWords, workWordsDirectory, type WorkExchange } from "./work-words-store.js";

/** A move that writes, and who made it when. */
export interface MoveWordsInput {
  readonly move: Extract<WorkMove, { ok: true }>;
  readonly by: WorkAgent;
  readonly at: string;
}

/**
 * Keeps a move's own words, a reason or an answer, with each of these records at the revision the
 * move leaves it, read from the move itself: an answer is kept before its move is written
 * (pli_d1c21572). A record the move does not change keeps nothing. Null when kept; otherwise what
 * went wrong, which never undoes the move.
 */
export async function keepMoveWords(
  itemIds: readonly string[],
  input: MoveWordsInput,
  kind: "reason" | "answer",
  text: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const { move, by, at } = input;
  const changes = new Map(
    move.events.flatMap((event) =>
      event.type === "plan.work.changed" ? [[event.payload.record.itemId, event.payload]] : [],
    ),
  );
  return keepWorkWords(
    itemIds,
    (itemId) => {
      const change = changes.get(itemId);
      if (change === undefined) return null;
      return {
        revision: change.record.revision,
        cause: kind === "reason" ? "problem" : change.cause,
        by: { agentId: by.agentId, workspaceId: by.workspaceId },
        at,
        text,
        [kind]: true,
      };
    },
    workWordsDirectory(environment),
  ).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

/** A problem's reason or an answer as a call shows it: who gave it, and their words. */
export interface KeptWords {
  readonly by: WorkAgent;
  readonly text: string;
}

/**
 * The reasons, or the answers, the call to `to` carries: those kept since the record's last call
 * reached its session, by anyone but `to`, oldest first.
 */
export function keptWordsFor(
  exchanges: readonly WorkExchange[],
  called: number,
  to: WorkAgent,
  kind: "reason" | "answer" = "reason",
): KeptWords[] {
  return exchanges.flatMap((exchange) => {
    const { revision, by, text } = exchange;
    const from: WorkAgent = { kind: "agent", agentId: by.agentId, workspaceId: by.workspaceId };
    const kept = exchange[kind] === true && revision > called && !sameParty(from, to);
    return kept ? [{ by: from, text }] : [];
  });
}
