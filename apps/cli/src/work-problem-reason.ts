// A problem verdict's reason, kept per record (pli_58e7f215). A turn's words go with every record
// the turn reached, so two `done --problem` in one turn sent both workers the same unrelated words,
// and each verdict's own reason reached no worker. `done --problem <reason>` keeps the reason with
// each record its move calls for the problem, and the call to that record's worker carries it.
import {
  answeredKey,
  type GivenProblem,
  NO_PROBLEM_ANSWERS,
  partyName,
  type ProblemAnswers,
  type ProblemQuestion,
  problemQuestions,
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

/** One record of the list, with the reasons kept and the problems whose reason is gone. */
interface RecordProblems {
  readonly record: WorkRecord;
  readonly exchanges: readonly WorkExchange[];
  readonly lost: readonly WorkParty[];
}

/** The kept problem of an exchange, by the time its verdict was said; null for any other words. */
const problemKept = ({ reason, cause, by, at }: WorkExchange): GivenProblem | null =>
  reason === true && cause === "problem" ? { agentId: by.agentId, at } : null;

/** The problem of a giver whose reason is gone, so its time is not known. */
const problemLost = (by: WorkParty): GivenProblem | null =>
  by.kind === "agent" ? { agentId: by.agentId, at: null } : null;

/** What was given on the record by another since `to`'s last answer to it. */
async function givenSinceAnswer(
  ledger: WorkLedger,
  record: WorkRecord,
  to: WorkAgent,
  directory: string | undefined,
): Promise<RecordProblems> {
  const answered = ledger.answered.get(answeredKey(record.itemId, to)) ?? 0;
  const all = await readWorkWords(record.itemId, directory);
  const kept = new Set(all.flatMap((words) => (words.reason ? [words.revision] : [])));
  const lost = (ledger.problemsGiven.get(record.itemId) ?? [])
    .filter(({ revision, by }) => revision > answered && !sameParty(by, to) && !kept.has(revision))
    .map(({ by }) => by)
    .filter((by, index, givers) => givers.findIndex((other) => sameParty(other, by)) === index);
  return { record, exchanges: all.filter(({ revision }) => revision > answered), lost };
}

/**
 * The problems standing on these records of `to`'s move, in their order: each given by another
 * after `to`'s last answer to the record (a result given or sent back), with the reasons kept since
 * then and who gave any whose reason is gone, so a reason that could not be read is never shown as
 * none, even beside another's. A wait, a question, or a step under the record answers nothing, so
 * it hides no problem. Not the call's floor, the last revision that reached the session: once a
 * call reaches it, a session that lost the call's words would read none of the reasons it carried.
 * A problem its reviewer later approved is left out: it no longer stands (pli_d1b5974c). `ask` reads
 * Git once for the whole list, and only when the ledger alone cannot decide.
 */
export async function problemsOf(
  ledger: WorkLedger,
  records: readonly WorkRecord[],
  to: WorkAgent,
  ask: (questions: readonly ProblemQuestion[]) => Promise<ProblemAnswers>,
  directory?: string,
): Promise<ProblemStanding[]> {
  const all = await Promise.all(
    records.map((record) => givenSinceAnswer(ledger, record, to, directory)),
  );
  const questions = all.flatMap(({ record, exchanges, lost }) =>
    [...exchanges.map(problemKept), ...lost.map(problemLost)].flatMap((problem) =>
      problem === null ? [] : problemQuestions(ledger, record, problem),
    ),
  );
  const answers = questions.length === 0 ? NO_PROBLEM_ANSWERS : await ask(questions);
  return all.flatMap(({ record, exchanges, lost }) => {
    const stands = (problem: GivenProblem | null) =>
      problem === null || problemStands(ledger, record, problem, answers);
    const reasons = keptReasonsSince(
      exchanges.filter((words) => stands(problemKept(words))),
      0,
      to,
    );
    const gone = lost.filter((by) => stands(problemLost(by)));
    return reasons.length > 0 || gone.length > 0
      ? [{ itemId: record.itemId, reasons, lost: gone }]
      : [];
  });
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
