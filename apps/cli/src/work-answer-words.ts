// pli_d1c21572: an answer's words, kept with the move that answers. An answer ends the question at
// once and makes the record it asks about the asker's move, but the answerer's words reached the
// asker only with the call, which waits for both conversations' turns to end; a turn of the asker
// in between read the record as plain work and asked again (pli_bc978ee6, 2026-12-08). `lervo work
// return --answer <text>` keeps the words with each record the answer changed, at the revision it
// left each, so the asker reads them wherever it reads the record: its next tool call, its list and
// turn context, and the call.
import {
  questionClosed,
  sameAgent,
  type QuestionClosed,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkParty,
  partyName,
} from "@lervo/repository-knowledge";

import { answerTextOf, WorkUsageError } from "./work-command-arguments.js";
import { keepMoveWords } from "./work-move-words.js";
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
  const answers = asks && !sameAgent(record.worker, by);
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

/**
 * Keeps the answer with each record the move changed: the question it ended, and the record that
 * became the asker's move. A miss never undoes the answer: it comes back as the line that tells
 * the answerer what was not kept; empty when it was kept.
 */
export async function keepAnswerWords(
  answer: string | null,
  input: {
    readonly ledger: WorkLedger;
    readonly move: Extract<WorkMove, { ok: true }>;
    readonly by: WorkAgent;
    readonly at: string;
  },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (answer === null || input.move.events.length === 0) return "";
  const changed = input.move.events.flatMap((event) =>
    event.type === "plan.work.changed" ? [event.payload.record.itemId] : [],
  );
  const records = [...new Set([input.move.itemId, ...changed])];
  const missed = await keepMoveWords(records, input, "answer", answer, environment);
  return missed === null
    ? ""
    : `The answer was written, but its words were not kept for the asker (${missed}). Tell them with an @mention: ${answer}`;
}

/** The answer kept with a record at this revision; null when none was kept there. */
export function answerAt(exchanges: readonly WorkExchange[], revision: number): string | null {
  return (
    exchanges.findLast((exchange) => exchange.answer === true && exchange.revision === revision)
      ?.text ?? null
  );
}

/** The answer kept with the record at its revision, read from this host's words. */
export async function readAnswer(
  record: { readonly itemId: string; readonly revision: number },
  directory?: string,
): Promise<string | null> {
  return answerAt(await readWorkWords(record.itemId, directory), record.revision);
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
  const words = closed.how === "answered" ? await readAnswer(question, directory) : null;
  return { ...closed, words };
}

/** What the asker reads on the record whose question another agent ended. */
export function questionEndedText(ended: QuestionEnded): string {
  const question = ended.questionId === ended.itemId ? "" : ` ${ended.questionId}`;
  const head = `${who(ended.by)} ${ended.how} your question${question}`;
  return ended.how === "dropped" ? head : answerText(head, ended.words);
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
