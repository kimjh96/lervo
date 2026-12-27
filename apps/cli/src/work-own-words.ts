// The own words of a `lervo work` command, kept with its move before the move is written
// (pli_50ee5baf). The words of handed work used to be the last message of the turn that handed it,
// so its call waited until that turn ended, while the called agent rested. A move that calls other
// agents now says its words to each of them itself, and the calls go out with them at once.
import { messageText } from "@lervo/message-catalog";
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

const calledList = new Intl.ListFormat("en", { type: "conjunction" });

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
    if (move.events.length === 0 && this.message !== undefined)
      return messageText("workWords.unsent");
    return [...this.missed, this.leftBehind()].filter((line) => line !== "").join("\n");
  }

  /** The line that names the records whose words could not be taken back; empty when none are left. */
  leftBehind(): string {
    return this.left === null
      ? ""
      : messageText("workWords.leftBehind", {
          itemIds: this.left.itemIds.join(", "),
          why: this.left.why,
        });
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
      const called = calledList.format(
        unreached.map((record) =>
          messageText("workWords.called", {
            agentId: calledAgent(record, this.said.by) ?? "",
            itemId: record.itemId,
          }),
        ),
      );
      throw new WorkUsageError(
        addressed === null
          ? messageText("workWords.wordless", { called, action })
          : messageText("workWords.unreached", { called, option: addressed.option }),
      );
    }
    if (message !== undefined && addressed !== null && calling.length > 0 && unreached.length === 0)
      throw new WorkUsageError(messageText("workWords.unneeded", { option: addressed.option }));
  }

  /** Keeps the message with each called record no other words reach; the note says what was not. */
  private async keepMessage(
    unreached: readonly WorkRecord[],
    input: MoveWordsInput,
  ): Promise<string> {
    if (this.message === undefined) return "";
    if (unreached.length === 0) return messageText("workWords.reachedNobody");
    const itemIds = unreached.map(({ itemId }) => itemId);
    const words = { kind: "message", text: messageTextOf(this.message) } as const;
    const missed = await keepMoveWords(itemIds, input, words, this.environment);
    return missed === null ? "" : messageText("workWords.notKept", { missed });
  }
}
