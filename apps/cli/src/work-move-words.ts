// A move's own words, kept per record apart from its turn's words: a problem's reason
// (pli_58e7f215), a returned result's (ADR-0895), an answer (pli_d1c21572), and a question
// (pli_eb6c143a). Each is kept with the records the move changed, at the revision the move left it;
// the call to a record's worker carries a reason or an answer once, and a question while it is open.
import {
  sameParty,
  type WorkAgent,
  type WorkCause,
  type WorkMove,
} from "@lervo/repository-knowledge";

import { keepWorkWords, workWordsDirectory, type WorkExchange } from "./work-words-store.js";

/** A move that writes, and who made it when. */
export interface MoveWordsInput {
  readonly move: Extract<WorkMove, { ok: true }>;
  readonly by: WorkAgent;
  readonly at: string;
}

/**
 * Keeps a move's own words, a reason, an answer, or a question, with each of these records at the revision the
 * move leaves it, read from the move itself: an answer is kept before its move is written
 * (pli_d1c21572). A record the move does not change keeps nothing. Null when kept; otherwise what
 * went wrong, which never undoes the move.
 */
export async function keepMoveWords(
  itemIds: readonly string[],
  input: MoveWordsInput,
  words: {
    readonly kind: "reason" | "answer" | "question";
    readonly text: string;
    /** Why the words were given; the change's own cause when left out. */
    readonly cause?: WorkCause;
  },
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
        cause: words.cause ?? change.cause,
        by: { agentId: by.agentId, workspaceId: by.workspaceId },
        at,
        text: words.text,
        [words.kind]: true,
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

/** Whose words an exchange holds. */
const giverOf = ({ by }: WorkExchange): WorkAgent => ({
  kind: "agent",
  agentId: by.agentId,
  workspaceId: by.workspaceId,
});

/** The exchanges of one kind kept after this revision, by anyone but `to`, oldest first. */
function keptSince(
  exchanges: readonly WorkExchange[],
  revision: number,
  to: WorkAgent,
  kind: "reason" | "answer",
): WorkExchange[] {
  return exchanges.filter(
    (exchange) =>
      exchange[kind] === true && exchange.revision > revision && !sameParty(giverOf(exchange), to),
  );
}

/** A reason with the cause of the change it was given for: a `problem` verdict, or a return. */
export interface KeptReason extends KeptWords {
  readonly cause: WorkCause | null;
}

/** The reasons kept after this revision, by anyone but `to`, oldest first, each with its cause. */
export function keptReasonsSince(
  exchanges: readonly WorkExchange[],
  revision: number,
  to: WorkAgent,
): KeptReason[] {
  return keptSince(exchanges, revision, to, "reason").map((exchange) => ({
    by: giverOf(exchange),
    text: exchange.text,
    cause: exchange.cause,
  }));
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
  return keptSince(exchanges, called, to, kind).map((exchange) => ({
    by: giverOf(exchange),
    text: exchange.text,
  }));
}
