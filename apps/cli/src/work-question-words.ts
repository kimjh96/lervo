// A question's words, kept with the move that asks (pli_eb6c143a). An ask marked the record as a
// question, but what was asked reached the asked agent only as the turn's last message, so a turn
// that asked by mistake, or wrote about other work last, left a question nobody could read. `lervo
// work ask --question <text>` keeps the words with the record at the revision the ask leaves it,
// before the move is written, and the asked agent reads them wherever it reads the record: its
// list, its turn context, and the call.
import {
  partyName,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { answerText } from "./work-answer-words.js";
import type { AskedWords } from "./work-command-arguments.js";
import { keepMoveWords, type MoveWordsInput } from "./work-move-words.js";
import { readWorkWords, workWordsDirectory, type WorkExchange } from "./work-words-store.js";

/**
 * What the asked side reads for this record: a title the record does not take is kept with it. An
 * open question asked again by the record's title alone goes on asking what it asked.
 */
function wordsOn(
  record: WorkRecord,
  { title, question }: AskedWords,
  open: string | undefined,
): string {
  if (question === null) return (title === record.title ? open : undefined) ?? title ?? "";
  return title === null || title === record.title ? question : `${title}\n${question}`;
}

/** Whether an ask gives the open question it asks again words that are not kept with it yet. */
export async function givesNewWords(
  ledger: WorkLedger,
  open: WorkRecord,
  asked: AskedWords,
  environment: NodeJS.ProcessEnv,
): Promise<boolean> {
  if (asked.question === null) return false;
  const exchanges = await readWorkWords(open.itemId, workWordsDirectory(environment));
  const kept = keptQuestion(ledger, open, exchanges)?.text;
  return wordsOn(open, asked, kept) !== kept;
}

/** The changes that ask, each on the record a question's words go with. */
const askedChanges = (move: MoveWordsInput["move"]) =>
  move.events.flatMap((event) =>
    event.type === "plan.work.changed" && event.payload.cause === "asked" ? [event] : [],
  );

/** The records a question goes with: each the move asks about. */
export const askedRecords = (move: MoveWordsInput["move"]): string[] =>
  askedChanges(move).map((event) => event.payload.record.itemId);

/**
 * Keeps the question with the record the move asks about; `lervo work ask` runs it before the move
 * is written. A miss never undoes the question: it comes back as the line that tells the asker what
 * was not kept; empty when it was kept. `ledger` is the one the move was planned on.
 */
export async function keepQuestionWords(
  asked: AskedWords,
  { move, by, at }: MoveWordsInput,
  ledger: WorkLedger,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const misses: string[] = [];
  for (const event of askedChanges(move)) {
    const { record } = event.payload;
    const before = ledger.records.get(record.itemId);
    const open =
      before?.question === true
        ? keptQuestion(
            ledger,
            before,
            await readWorkWords(record.itemId, workWordsDirectory(environment)),
          )?.text
        : undefined;
    const text = wordsOn(record, asked, open);
    const input = { move: { ...move, events: [event] }, by, at };
    const missed = await keepMoveWords(
      [record.itemId],
      input,
      { kind: "question", text },
      environment,
    );
    if (missed !== null)
      misses.push(
        `${record.itemId} was asked, but the words of its question were not kept (${missed}). Tell ${partyName(record.with)} with an @mention: ${text}`,
      );
  }
  return misses.join("\n");
}

/** The words kept at the revision of the record's last ask. */
function keptQuestion(
  ledger: WorkLedger,
  record: WorkRecord,
  exchanges: readonly WorkExchange[],
): WorkExchange | undefined {
  const revision = ledger.askedRevision.get(record.itemId);
  return exchanges.findLast(
    (exchange) => exchange.question === true && exchange.revision === revision,
  );
}

/** An open question as its reader sees it: who asked, and the words, or null when none were kept. */
export interface QuestionAsked {
  readonly itemId: string;
  readonly by: WorkParty;
  readonly words: string | null;
}

/**
 * What an open question asks, by the words kept at the revision of its last ask, so an earlier
 * question on the same record is never read as this one. Null when the record asks nothing, or when
 * its title is all that is kept of a question record, which is named by what it asks.
 */
export function questionAsked(
  ledger: WorkLedger,
  record: WorkRecord,
  exchanges: readonly WorkExchange[],
): QuestionAsked | null {
  if (!record.question) return null;
  const kept = keptQuestion(ledger, record, exchanges);
  if (kept === undefined)
    return ledger.questions.has(record.itemId)
      ? null
      : { itemId: record.itemId, by: record.worker, words: null };
  if (kept.text === record.title) return null;
  const by: WorkAgent = {
    kind: "agent",
    agentId: kept.by.agentId,
    workspaceId: kept.by.workspaceId,
  };
  return { itemId: record.itemId, by, words: kept.text };
}

/** What each of these records asks, in their order, read from this host's words. */
export async function questionsOf(
  ledger: WorkLedger,
  records: readonly WorkRecord[],
  directory?: string,
): Promise<QuestionAsked[]> {
  const asked = await Promise.all(
    records
      .filter(({ question }) => question)
      .map(async (record) =>
        questionAsked(ledger, record, await readWorkWords(record.itemId, directory)),
      ),
  );
  return asked.filter((question) => question !== null);
}

/** What the asked agent reads on its record. */
export const questionAskedText = ({ by, words }: QuestionAsked): string =>
  answerText(`a question to answer, from ${partyName(by)}`, words);

/** What the owner's delegate reads on a question the owner holds. */
export const ownerAskedText = ({ words }: QuestionAsked): string =>
  answerText("it asks the owner", words);
