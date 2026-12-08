// A move's own words, kept per record apart from its turn's words: a problem's reason
// (pli_58e7f215) and an answer (pli_d1c21572). Each is kept with every record the move changed, at
// the revision the move left it, and the call to that record's worker carries it once.
import { sameParty, type WorkAgent, type WorkLedger } from "@lervo/repository-knowledge";

import { keepWorkWords, workWordsDirectory, type WorkExchange } from "./work-words-store.js";

/**
 * Keeps a move's own words, a reason or an answer, with each of these records at the revision the
 * move left it. Null when kept; otherwise what went wrong, which never undoes the move.
 */
export async function keepMoveWords(
  itemIds: readonly string[],
  input: { readonly ledger: WorkLedger; readonly by: WorkAgent; readonly at: string },
  kind: "reason" | "answer",
  text: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const { ledger, by, at } = input;
  return keepWorkWords(
    itemIds,
    (itemId) => {
      const record = ledger.records.get(itemId);
      if (record === undefined) return null;
      return {
        revision: record.revision,
        cause: kind === "reason" ? "problem" : (ledger.causes.get(itemId) ?? null),
        by: { agentId: by.agentId, workspaceId: by.workspaceId },
        at: ledger.changedAt.get(itemId) ?? at,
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
