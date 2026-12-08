// A problem verdict's reason, kept per record (pli_58e7f215). A turn's words go with every record
// the turn reached, so two `done --problem` in one turn sent both workers the same unrelated words,
// and each verdict's own reason reached no worker. `done --problem <reason>` keeps the reason with
// each record its move calls for the problem, and the call to that record's worker carries it.
import {
  answeredKey,
  partyName,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { answerText } from "./work-answer-words.js";
import { problemReasonOf } from "./work-command-arguments.js";
import {
  keepMoveWords,
  keptWordsFor,
  type KeptWords,
  type MoveWordsInput,
} from "./work-move-words.js";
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
  input: MoveWordsInput,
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

/**
 * The problem that made a record the agent's move, as its list shows it (pli_dddb9e67): the
 * reasons others kept with the change that called it, so a session that lost the call's words,
 * such as after a compaction, still reads why. `by` names who gave it when no reason was kept.
 */
export interface ProblemStanding {
  readonly itemId: string;
  readonly by: WorkParty | null;
  readonly reasons: readonly KeptWords[];
}

/**
 * The problems standing on these records of `to`'s move, in their order: the reasons kept after
 * `to`'s last answer to the record (a result given or sent back), and a record given a problem since
 * then with no reason kept, so a reason that could not be read is never shown as none. A wait, a
 * question, or a step under the record answers nothing, so it hides no problem (Orin, #1588). Not
 * the call's floor, the last revision that reached the session: once a call reaches it, a session
 * that lost the call's words would read none of the reasons that call carried.
 */
export async function problemsOf(
  ledger: WorkLedger,
  records: readonly WorkRecord[],
  to: WorkAgent,
  directory?: string,
): Promise<ProblemStanding[]> {
  const standing = await Promise.all(
    records.map(async (record): Promise<ProblemStanding | null> => {
      const exchanges = await readWorkWords(record.itemId, directory);
      const answered = ledger.answered.get(answeredKey(record.itemId, to)) ?? 0;
      const reasons = keptWordsFor(exchanges, answered, to, "reason");
      if (reasons.length > 0) return { itemId: record.itemId, by: null, reasons };
      const problem = ledger.lastProblem.get(record.itemId);
      return problem !== undefined && problem.revision > answered
        ? { itemId: record.itemId, by: problem.by, reasons: [] }
        : null;
    }),
  );
  return standing.filter((problem) => problem !== null);
}

/** A standing problem as a list line says it: each reason's giver and words. */
export function problemStandingText(problem: ProblemStanding): string {
  if (problem.reasons.length === 0) {
    const by = problem.by === null ? "A reviewer" : partyName(problem.by);
    return `${by} found a problem; its reason was not kept on this host`;
  }
  return problem.reasons
    .map(({ by, text }) => answerText(`${partyName(by)} found a problem`, text))
    .join("\n");
}
