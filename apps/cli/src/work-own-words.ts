// The own words of a `lervo work` command, kept with its move before the move is written
// (pli_50ee5baf). The words of handed work used to be the last message of the turn that handed it,
// so its call waited until that turn ended, while the called agent rested. A move that calls other
// agents now says its words to each of them itself, and the calls go out with them at once.
import { calledAgent, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";

import { answerRecords, keepAnswerWords } from "./work-answer-words.js";
import { type AskedWords, messageTextOf, WorkUsageError } from "./work-command-arguments.js";
import type { BeforeMove, MoveWords } from "./work-command-moves.js";
import { keepMoveWords, type MoveWordsInput } from "./work-move-words.js";
import { keepProblemReason, problemRecords } from "./work-problem-reason.js";
import { askedRecords, keepQuestionWords } from "./work-question-words.js";
import { keepReturnReason, returnRecords } from "./work-return-reason.js";
import { forgetOwnWords, workWordsDirectory } from "./work-words-store.js";

/** What a command says with its move: a message, and at most one of the others. */
interface OwnWordsGiven {
  readonly message: string | undefined;
  readonly problem: string | undefined;
  readonly answer: string | null;
  readonly reason: string | null;
  readonly asked: AskedWords | null;
}

type Move = Parameters<BeforeMove>[0];

/** The words an option says to the records it is about, and to no other the move changes. */
interface AddressedWords {
  readonly option: string;
  readonly records: (move: Move) => readonly string[];
  /** Keeps them; the line that says what was not kept, empty when all were. */
  readonly keep: (input: MoveWordsInput) => Promise<string>;
}

/** What a command says about its own words; each text is defined here once. */
const OWN_WORDS_TEXT = {
  /** The same work assigned again is the record already open, so no call goes out for it. */
  unsent: "This work was already open as it is, so nothing changed and --message was not sent.",
  reachedNobody: "This change called no other agent, so --message reached nobody.",
  notKept: (missed: string) =>
    `The work changed, but your message was not kept (${missed}). The called agent waits for your turn's last message instead: say it there.`,
  leftBehind: (itemIds: readonly string[], why: string) =>
    `work_words_left_behind: words kept for a change that was not written could not be taken back from ${itemIds.join(", ")} (${why}). A later call on that work may carry them.`,
  wordless: (called: string, orReason: boolean) =>
    `This calls ${called}, so say what they need to know with --message <text>${orReason ? ", or why it goes back with --reason <text>" : ""}: they may start with it before your turn ends. Nothing was changed.`,
  unreached: (called: string, option: string) =>
    `This also calls ${called}, which ${option} does not reach, so say what they need to know with --message <text> beside it: they may start with it before your turn ends. Nothing was changed.`,
  unneeded: (option: string) =>
    `${option} reaches everyone this change calls, so --message would reach nobody: say it all with ${option}. Nothing was changed.`,
};

const changedRecords = (move: Move): WorkRecord[] =>
  move.events.flatMap((event) =>
    event.type === "plan.work.changed" ? [event.payload.record] : [],
  );

/** The option that says words to its own records, with what they are; null when none is given. */
function addressedWords(
  { problem, answer, reason, asked }: OwnWordsGiven,
  ledger: () => WorkLedger,
  environment: NodeJS.ProcessEnv,
): AddressedWords | null {
  if (asked !== null)
    return {
      option: "--question",
      records: askedRecords,
      keep: (input) => keepQuestionWords(asked, input, ledger(), environment),
    };
  if (answer !== null)
    return {
      option: "--answer",
      records: answerRecords,
      keep: (input) => keepAnswerWords(answer, input, environment),
    };
  if (reason !== null)
    return {
      option: "--reason",
      records: returnRecords,
      keep: (input) => keepReturnReason(reason, input, environment),
    };
  if (problem !== undefined)
    return {
      option: "--problem",
      records: problemRecords,
      keep: (input) => keepProblemReason(problem, input, environment),
    };
  return null;
}

/** Keeps a command's own words with the move it plans, and takes them back when none is written. */
export class OwnWords implements MoveWords {
  private readonly message: string | undefined;
  private readonly addressed: AddressedWords | null;
  private kept: readonly string[] = [];
  private missed: readonly string[] = [];
  /** The records that may still hold words of a change that was not written, and why. */
  private left: { readonly itemIds: readonly string[]; readonly why: string } | null = null;

  constructor(
    given: OwnWordsGiven,
    private readonly said: Omit<MoveWordsInput, "move">,
    private readonly action: string,
    /** The records as they are when the words are kept. */
    ledger: () => WorkLedger,
    private readonly environment: NodeJS.ProcessEnv,
  ) {
    this.message = given.message;
    this.addressed = addressedWords(given, ledger, environment);
  }

  /** The lines that say which words reached nobody, were not kept, or stayed; empty when none did. */
  note(move: Move): string {
    if (move.events.length === 0 && this.message !== undefined) return OWN_WORDS_TEXT.unsent;
    return [...this.missed, this.leftBehind()].filter((line) => line !== "").join("\n");
  }

  /** The line that names the records whose words could not be taken back; empty when none are left. */
  leftBehind(): string {
    return this.left === null ? "" : OWN_WORDS_TEXT.leftBehind(this.left.itemIds, this.left.why);
  }

  /** Runs before the move is written, again for a move that is decided again. */
  readonly keep: BeforeMove = async (move) => {
    // Words left by the last try are of this command too, so they go before new ones are kept.
    if (this.left !== null) await this.forget();
    const calling = changedRecords(move).filter(
      (record) => calledAgent(record, this.said.by) !== null,
    );
    const reached = new Set(this.addressed?.records(move));
    const unreached = calling.filter(({ itemId }) => !reached.has(itemId));
    this.check(calling, unreached);
    const input = { ...this.said, move };
    const told = this.message === undefined ? [] : unreached.map(({ itemId }) => itemId);
    this.kept = [...reached, ...told];
    const addressed = (await this.addressed?.keep(input)) ?? "";
    this.missed = [addressed, await this.keepMessage(unreached, input)];
  };

  /**
   * Takes back what was kept for a move that was not written. It never throws, so the reason the
   * move was not written is what the command answers; `leftBehind` says what stayed (pli_5a860cb9).
   */
  readonly forget = async (): Promise<void> => {
    const { by, at } = this.said;
    const itemIds = [...new Set([...(this.left?.itemIds ?? []), ...this.kept])];
    this.kept = [];
    try {
      await forgetOwnWords(itemIds, { by, at }, workWordsDirectory(this.environment));
      this.left = null;
    } catch (error) {
      this.left = { itemIds, why: error instanceof Error ? error.message : String(error) };
    }
  };

  /**
   * Refuses, before anything changes, a move that calls an agent no words of the command reach, and
   * a message no called agent is left for. Both are read from each record the move itself calls, so
   * no command is named here.
   */
  private check(calling: readonly WorkRecord[], unreached: readonly WorkRecord[]): void {
    const { message, addressed, action } = this;
    if (message === undefined && unreached.length > 0) {
      const called = unreached
        .map((record) => `${calledAgent(record, this.said.by)} on ${record.itemId}`)
        .join(" and ");
      throw new WorkUsageError(
        addressed === null
          ? OWN_WORDS_TEXT.wordless(called, action === "return")
          : OWN_WORDS_TEXT.unreached(called, addressed.option),
      );
    }
    if (message !== undefined && addressed !== null && calling.length > 0 && unreached.length === 0)
      throw new WorkUsageError(OWN_WORDS_TEXT.unneeded(addressed.option));
  }

  /** Keeps the message with each called record no other words reach; the note says what was not. */
  private async keepMessage(
    unreached: readonly WorkRecord[],
    input: MoveWordsInput,
  ): Promise<string> {
    if (this.message === undefined) return "";
    if (unreached.length === 0) return OWN_WORDS_TEXT.reachedNobody;
    const itemIds = unreached.map(({ itemId }) => itemId);
    const words = { kind: "message", text: messageTextOf(this.message) } as const;
    const missed = await keepMoveWords(itemIds, input, words, this.environment);
    return missed === null ? "" : OWN_WORDS_TEXT.notKept(missed);
  }
}
