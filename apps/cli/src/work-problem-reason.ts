// A problem verdict's reason, kept per record (pli_58e7f215). A turn's words go with every record
// the turn reached, so two `done --problem` in one turn sent both workers the same unrelated words,
// and each verdict's own reason reached no worker. `done --problem <reason>` keeps the reason with
// each record its move calls for the problem, and the call to that record's worker carries it.
import {
  answeredKey,
  partyName,
  problemStands,
  sameParty,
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
  keptReasonsSince,
  type KeptReason,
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
    { kind: "reason", text: reason, cause: "problem" },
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
 * such as after a compaction, still reads why. `lost` names who gave each problem whose reason
 * this host no longer keeps, beside the reasons it kept (Orin, #1588). A returned result's reason
 * stands beside them with its own cause; a return needs none, so a missing one is not said lost.
 */
export interface ProblemStanding {
  readonly itemId: string;
  readonly reasons: readonly KeptReason[];
  readonly lost: readonly WorkParty[];
}

/**
 * The problems standing on these records of `to`'s move, in their order: each given by another
 * after `to`'s last answer to the record (a result given or sent back), with the reasons kept since
 * then and who gave any whose reason is gone, so a reason that could not be read is never shown as
 * none, even beside another's. A wait, a question, or a step under the record answers nothing, so
 * it hides no problem. Not the call's floor, the last revision that reached the session: once a
 * call reaches it, a session that lost the call's words would read none of the reasons it carried.
 * A problem its reviewer later approved is left out: it no longer stands (pli_d1b5974c).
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
      // A reason is kept at the time its verdict was said, so the two are matched by it.
      const unapproved = exchanges.filter(
        ({ reason, cause, by, at }) =>
          !(reason === true && cause === "problem") ||
          problemStands(ledger, record, { agentId: by.agentId, at }),
      );
      const reasons = keptReasonsSince(unapproved, answered, to);
      const kept = new Set(exchanges.flatMap((words) => (words.reason ? [words.revision] : [])));
      const given = (ledger.problemsGiven.get(record.itemId) ?? []).filter(
        ({ revision, by }) => revision > answered && !sameParty(by, to),
      );
      const lost = given
        .filter(
          ({ revision, by }) =>
            !kept.has(revision) &&
            (by.kind !== "agent" ||
              problemStands(ledger, record, { agentId: by.agentId, at: null })),
        )
        .map(({ by }) => by)
        .filter((by, index, all) => all.findIndex((other) => sameParty(other, by)) === index);
      return reasons.length > 0 || lost.length > 0
        ? { itemId: record.itemId, reasons, lost }
        : null;
    }),
  );
  return standing.filter((problem) => problem !== null);
}

/** A standing problem as a list line says it: each reason's giver and words, then each lost one. */
export function problemStandingText(problem: ProblemStanding): string {
  // A `return --reason` keeps its reason as a problem does (ADR-0895), but it is no verdict.
  const reasons = problem.reasons.map(({ by, text, cause }) =>
    answerText(
      `${partyName(by)} ${cause === "problem" ? "found a problem" : "sent it back"}`,
      text,
    ),
  );
  const lost = problem.lost.map(
    (by) => `${partyName(by)} found a problem; its reason was not kept on this host`,
  );
  return [...reasons, ...lost].join("\n");
}
