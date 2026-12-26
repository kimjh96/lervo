// The own words of a `lervo work` command, kept with its move before the move is written
// (pli_50ee5baf). The words of handed work used to be the last message of the turn that handed it,
// so its call waited until that turn ended, while the called agent rested. A move that calls another
// agent now says its words itself, and the call goes out with them at once.
import { calledAgent, type WorkLedger, type WorkRecord } from "@lervo/repository-knowledge";

import { keepAnswerWords } from "./work-answer-words.js";
import { type AskedWords, messageTextOf, WorkUsageError } from "./work-command-arguments.js";
import type { BeforeMove } from "./work-command-moves.js";
import { keepMoveWords, type MoveWordsInput } from "./work-move-words.js";
import { keepProblemReason } from "./work-problem-reason.js";
import { keepQuestionWords } from "./work-question-words.js";
import { keepReturnReason } from "./work-return-reason.js";
import { forgetOwnWords, workWordsDirectory } from "./work-words-store.js";

/** What a command says with its move; at most one is given. */
interface OwnWordsGiven {
  readonly message: string | undefined;
  readonly problem: string | undefined;
  readonly answer: string | null;
  readonly reason: string | null;
  readonly asked: AskedWords | null;
}

type Move = Parameters<BeforeMove>[0];

/** What a command says about its own words; each text is defined here once. */
const OWN_WORDS_TEXT = {
  /** The same work assigned again is the record already open, so no call goes out for it. */
  unsent: "This work was already open as it is, so nothing changed and --message was not sent.",
  reachedNobody: "This change called no other agent, so --message reached nobody.",
  notKept: (missed: string) =>
    `The work changed, but your message was not kept (${missed}). The called agent waits for your turn's last message instead: say it there.`,
  wordless: (agentId: string | null, itemId: string, orReason: boolean) =>
    `This calls ${agentId} on ${itemId}, so say what they need to know with --message <text>${orReason ? ", or why it goes back with --reason <text>" : ""}: they may start with it before your turn ends. Nothing was changed.`,
};

const changedRecords = (move: Move): WorkRecord[] =>
  move.events.flatMap((event) =>
    event.type === "plan.work.changed" ? [event.payload.record] : [],
  );

/** The records whose move calls an agent other than `by`, which reads the command's words. */
const callingRecords = ({ move, by }: MoveWordsInput): WorkRecord[] =>
  changedRecords(move).filter((record) => calledAgent(record, by) !== null);

const saysNothing = ({ message, problem, answer, reason, asked }: OwnWordsGiven): boolean =>
  message === undefined &&
  problem === undefined &&
  answer === null &&
  reason === null &&
  asked === null;

/**
 * Refuses a move that calls another agent and says nothing to it, before anything changes. Which
 * moves those are is read from the move itself, so no command is named here.
 */
function refuseWordless(action: string, input: MoveWordsInput): void {
  const [record] = callingRecords(input);
  if (record === undefined) return;
  throw new WorkUsageError(
    OWN_WORDS_TEXT.wordless(calledAgent(record, input.by), record.itemId, action === "return"),
  );
}

/** Keeps the message with each record that calls another agent; the note says what was not kept. */
async function keepMessage(
  message: string,
  input: MoveWordsInput,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const text = messageTextOf(message);
  const itemIds = callingRecords(input).map(({ itemId }) => itemId);
  if (itemIds.length === 0) return OWN_WORDS_TEXT.reachedNobody;
  const missed = await keepMoveWords(itemIds, input, { kind: "message", text }, environment);
  return missed === null ? "" : OWN_WORDS_TEXT.notKept(missed);
}

/** Keeps a command's own words with the move it plans, and takes them back when none is written. */
export class OwnWords {
  private kept: readonly string[] = [];
  private missed = "";

  constructor(
    private readonly given: OwnWordsGiven,
    private readonly said: Omit<MoveWordsInput, "move">,
    private readonly action: string,
    /** The records as they are when the words are kept. */
    private readonly ledger: () => WorkLedger,
    private readonly environment: NodeJS.ProcessEnv,
  ) {}

  /** The line that says which words reached nobody or were not kept; empty when all were. */
  note(move: Move): string {
    if (move.events.length === 0 && this.given.message !== undefined) return OWN_WORDS_TEXT.unsent;
    return this.missed;
  }

  /** Runs before the move is written, again for a move that is decided again. */
  readonly keep: BeforeMove = async (move) => {
    const input = { ...this.said, move };
    if (saysNothing(this.given)) return refuseWordless(this.action, input);
    await this.forget();
    this.kept = changedRecords(move).map(({ itemId }) => itemId);
    this.missed = await this.write(input);
  };

  /** Takes back what was kept for a move that was not written. */
  async forget(): Promise<void> {
    const { by, at } = this.said;
    await forgetOwnWords(this.kept, { by, at }, workWordsDirectory(this.environment));
    this.kept = [];
  }

  private write(input: MoveWordsInput): Promise<string> {
    const { message, problem, answer, reason, asked } = this.given;
    const { environment } = this;
    if (message !== undefined) return keepMessage(message, input, environment);
    if (asked !== null) return keepQuestionWords(asked, input, this.ledger(), environment);
    if (answer !== null) return keepAnswerWords(answer, input, environment);
    if (reason !== null) return keepReturnReason(reason, input, environment);
    return keepProblemReason(problem, input, environment);
  }
}
