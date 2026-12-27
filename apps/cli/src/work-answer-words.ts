// pli_d1c21572: an answer's words, kept with the move that answers. An answer ends the question at
// once and makes the record it asks about the asker's move, but the answerer's words reached the
// asker only with the call, which waits for both conversations' turns to end; a turn of the asker
// in between read the record as plain work and asked again (pli_bc978ee6, 2026-12-08). `lervo work
// return --answer <text>` keeps the words with each record the answer changes, at the revision it
// leaves each, before the move is written (Orin, #1505: kept after it, a tool call in between said
// the answer without them, once). The asker reads them wherever it reads the record: its next tool
// call, its list and turn context, and the call.
import {
  answersQuestion,
  questionClosed,
  sameParty,
  untoldQuestions,
  type QuestionClosed,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
  partyName,
} from "@lervo/repository-knowledge";

import { answerTextOf, WorkUsageError } from "./work-command-arguments.js";
import { type AskedBeforeClose, askedHead, askedIn } from "./work-closed-words.js";
import {
  type KeptWords,
  keepMoveWords,
  keptWordsFor,
  type MoveWordsInput,
} from "./work-move-words.js";
import { readWorkWords, type WorkExchange } from "./work-words-store.js";

/**
 * The words a `return` gives as its answer, checked before anything changes: a return that answers
 * a question its record's worker asked needs them, and no other return takes them. A record that
 * is not open is left to the move, which refuses it.
 */
export function answerOfReturn(
  ledger: WorkLedger,
  itemId: string,
  by: WorkAgent,
  answer: string | undefined,
): string | null {
  const record = ledger.records.get(itemId);
  const text = answer === undefined ? null : answerTextOf(answer);
  if (record === undefined || record.state !== "open") return text;
  const asks = ledger.questions.has(itemId) || record.question;
  const answers = asks && answersQuestion(record, by);
  if (answers && text === null)
    throw new WorkUsageError(
      `${itemId} is a question ${record.worker.kind === "agent" ? record.worker.agentId : "the owner"} asked: give your answer with --answer <text>, which the asker reads with the record at once.`,
    );
  if (!answers && text !== null)
    throw new WorkUsageError(
      "--answer goes with a return that answers a question another agent asked.",
    );
  return text;
}

/** The records an answer goes with: the question it ends, and each record its move changes. */
export const answerRecords = (move: MoveWordsInput["move"]): string[] => [
  ...new Set([
    move.itemId,
    ...move.events.flatMap((event) =>
      event.type === "plan.work.changed" ? [event.payload.record.itemId] : [],
    ),
  ]),
];

/**
 * Keeps the answer with each record the move changes: the question it ends, and the record that
 * becomes the asker's move; `lervo work return` runs it before the move is written. A miss never
 * undoes the answer: it comes back as the line that tells the answerer what was not kept; empty
 * when it was kept.
 */
export async function keepAnswerWords(
  answer: string | null,
  input: MoveWordsInput,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (answer === null || input.move.events.length === 0) return "";
  const missed = await keepMoveWords(
    answerRecords(input.move),
    input,
    { kind: "answer", text: answer },
    environment,
  );
  return missed === null
    ? ""
    : `The answer was written, but its words were not kept for the asker (${missed}). Tell them with an @mention: ${answer}`;
}

/**
 * The answer its answerer kept with a record at this revision; null when none was kept there. Only
 * an agent's `return --answer` keeps words: an owner's answer has none, and words another agent
 * kept at the same revision, such as those of an answer whose write started over, are not its.
 */
export function answerAt(
  exchanges: readonly WorkExchange[],
  revision: number,
  by: WorkParty,
): string | null {
  if (by.kind !== "agent") return null;
  return (
    exchanges.findLast(
      (exchange) =>
        exchange.answer === true &&
        exchange.revision === revision &&
        exchange.by.agentId === by.agentId,
    )?.text ?? null
  );
}

/** A question that ended, as the call that tells it says: its answer's words, and what was asked. */
export interface QuestionTold {
  readonly itemId: string;
  readonly title: string;
  /** Whether the called agent asked it, so its session knows what the answer is to. */
  readonly ownQuestion: boolean;
  /** Null when it was dropped, or when no words of its answer were kept. */
  readonly answer: KeptWords | null;
  /** What was asked, when it was asked in a conversation closed since (ADR-0879). */
  readonly asked: AskedBeforeClose | null;
}

/**
 * What the call of `record` to `to` tells of its questions: each that ended since the record's last
 * call, in the order they ended, and the answers kept with the record itself that none of those
 * holds. A record that waits for two questions changes only when the last one ends, so the first
 * answer is read from its question.
 */
export async function questionsTold(
  ledger: WorkLedger,
  record: WorkRecord,
  to: WorkAgent,
  exchanges: readonly WorkExchange[],
  wordsOf: ((itemId: string) => Promise<readonly WorkExchange[]>) | undefined,
): Promise<{ questions: QuestionTold[]; answers: KeptWords[] }> {
  // An agent is not told the answers it gave itself, as when the asker's work came to it.
  const ended = untoldQuestions(ledger, record).filter(({ itemId }) => {
    const by = ledger.causedBy.get(itemId);
    return by === undefined || !sameParty(by, to);
  });
  const questions = await Promise.all(
    ended.map(async (question): Promise<QuestionTold> => {
      const { itemId, title, revision } = question;
      const own = (await wordsOf?.(itemId)) ?? [];
      const by = ledger.causedBy.get(itemId);
      const text = by === undefined ? null : answerAt(own, revision, by);
      const answer = by?.kind === "agent" && text !== null ? { by, text } : null;
      const ownQuestion = sameParty(question.worker, to);
      return { itemId, title, ownQuestion, answer, asked: askedIn(question, own) };
    }),
  );
  const answers = keptWordsFor(exchanges, ledger.called.get(record.itemId) ?? 0, to, "answer");
  const told = ({ by, text }: KeptWords): boolean =>
    questions.some(({ answer }) => answer?.text === text && answer.by.agentId === by.agentId);
  return {
    questions: questions.filter(({ answer, asked }) => answer !== null || asked !== null),
    answers: answers.filter((answer) => !told(answer)),
  };
}

/** The answer `by` kept with the record at its revision, read from this host's words. */
export async function readAnswer(
  record: { readonly itemId: string; readonly revision: number },
  by: WorkParty,
  directory?: string,
): Promise<string | null> {
  return answerAt(await readWorkWords(record.itemId, directory), record.revision, by);
}

/** An answer as a line says it: what happened, then its words, or that they were not kept. */
export function answerText(head: string, words: string | null): string {
  if (words === null) return `${head}; its words were not kept on this host`;
  const indented = words
    .trim()
    .split(/\r?\n/u)
    .map((line) => `  ${line}`)
    .join("\n");
  return `${head}:\n${indented}`;
}

/** A record's question another agent ended, with the answer's words when it was answered. */
export interface QuestionEnded extends QuestionClosed {
  readonly words: string | null;
  /** What was asked, when it was asked in a conversation closed since (ADR-0879). */
  readonly asked?: AskedBeforeClose;
}

/** The question the record's last change ended, read with its words; null when there is none. */
export async function questionEnded(
  ledger: WorkLedger,
  record: { readonly itemId: string },
  directory?: string,
): Promise<QuestionEnded | null> {
  const current = ledger.records.get(record.itemId);
  const closed = current === undefined ? null : questionClosed(ledger, current);
  if (closed === null) return null;
  const question = ledger.records.get(closed.questionId)!;
  const exchanges = await readWorkWords(question.itemId, directory);
  const words =
    closed.how === "answered" ? answerAt(exchanges, question.revision, closed.by) : null;
  const asked = askedIn(question, exchanges);
  return { ...closed, words, ...(asked === null ? {} : { asked }) };
}

/** What the asker reads on the record whose question another agent ended. */
export function questionEndedText(ended: QuestionEnded): string {
  const question = ended.questionId === ended.itemId ? "" : ` ${ended.questionId}`;
  const head = `${who(ended.by)} ${ended.how} your question${question}`;
  const said = ended.how === "dropped" ? head : answerText(head, ended.words);
  if (ended.asked === undefined) return said;
  return `${said}\n  ${answerText(askedHead(ended.asked, partyName(ended.asked.by)), ended.asked.text)}`;
}

const who = (party: WorkParty): string => partyName(party);

/** The answers of these records, in their order: each whose last change ended its question. */
export async function answersOf(
  ledger: WorkLedger,
  records: readonly { readonly itemId: string }[],
  directory?: string,
): Promise<QuestionEnded[]> {
  const ended = await Promise.all(
    records.map((record) => questionEnded(ledger, record, directory)),
  );
  return ended.filter((answer) => answer !== null);
}
