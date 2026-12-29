// One session as the work link follows it (ADR-0700): what was given to it since its last turn ended,
// so that a message its provider never got can be taken out again, however late that is told.
import { newSessionTurn, type SessionTurn, type TurnMessages } from "./room-turn.js";

/**
 * How a turn ended, as it goes to the work room, with its messages that may name an agent or ended
 * an answer, its last words too ({@link SessionTurn}).
 */
export interface SessionEnd<End> extends TurnMessages {
  readonly end: End;
  /** A command or a subagent the turn started still runs, so the turn has not ended yet. */
  readonly background: boolean;
  /** When the turn began ({@link WorkSession.since}); null when this process did not see that. */
  readonly startedMs: number | null;
  /** The owner's messages the turn read and answered, by their records' numbers (ADR-1085). */
  readonly answered?: readonly string[];
}

interface Given {
  /** The number of the message or call; null for a turn the provider began by itself. */
  readonly id: string | null;
  readonly afterStop: boolean;
  /** When it was given or began, in epoch milliseconds; null when this process did not see that. */
  readonly at: number | null;
}

export class WorkSession<End> {
  /** Commands and subagents that still run, as the provider last said. */
  tasks = 0;
  readonly turn: SessionTurn = newSessionTurn();
  private given: Given[] = [];
  /** The owner stopped the turn that runs: its end, however late, says nothing more. */
  private stopped = false;
  /**
   * What ran was judged without its end, which no core had read (`turns.ended` with `unread`). Its
   * provider may still tell that end, so the next one may be that, and not the end of what was
   * given since ({@link takesLateEnd}).
   */
  private unread = false;
  /** The number of the turn that goes on after Lervo paused this one, until it is written. */
  private pausedFor: string | null = null;
  /** An end that was taken for the stopped turn's, and the messages that turn was made of. */
  private taken: {
    readonly of: Set<string | null>;
    /** What was given after the stop, and whose turn that end may have been. */
    readonly next: readonly Given[];
    readonly end: SessionEnd<End>;
  } | null = null;

  get running(): boolean {
    return this.given.length > 0;
  }

  /** A turn runs that the owner did not stop. */
  get busy(): boolean {
    return this.running && !this.stopped;
  }

  /** Whether the message or call is among what its turn is of, or was taken to be. */
  holds(id: string): boolean {
    return (
      this.pausedFor === id ||
      this.given.some((item) => item.id === id) ||
      this.taken?.of.has(id) === true
    );
  }

  get paused(): string | null {
    return this.pausedFor;
  }

  /**
   * Lervo paused the turn that runs, and `id` goes on with it (ADR-1076). Until `id` is written, what
   * was given stays given: the work goes on, and no end meanwhile is the end of it.
   */
  pause(id: string): void {
    this.pausedFor = id;
  }

  /** Whether `id` is the turn that goes on after the pause, which is over once it is written. */
  goesOn(id: string, at: number): boolean {
    if (this.pausedFor !== id) return false;
    this.pausedFor = null;
    this.gave(id, at);
    return true;
  }

  /**
   * Its provider process ended. Answers whether it ended to start again for a paused turn, whose work
   * goes on there; what ran in the background ended with the process.
   */
  startsAgain(): boolean {
    if (this.pausedFor === null) return false;
    this.tasks = 0;
    return true;
  }

  /** The turn that was to go on is not written, so the paused one is over. */
  goesOnNoMore(id: string): void {
    if (this.pausedFor === id) this.pausedFor = null;
    this.given = this.given.filter((item) => item.id !== id);
  }

  /**
   * The numbers of the messages and calls the next end closes, in the order they were given: of a
   * stopped turn, only what came before the stop, as {@link ended} takes it (Bora, #1787).
   */
  get ids(): readonly string[] {
    return this.closing(this.given).flatMap(({ id }) => (id === null ? [] : [id]));
  }

  /** Of `given`, what the next end closes. */
  private closing(given: readonly Given[]): readonly Given[] {
    return this.stopped ? given.filter(({ afterStop }) => !afterStop) : given;
  }

  /**
   * When the turn that runs began, in epoch milliseconds: the first of what it is of. Null when no
   * turn runs, or when this process did not see it begin, such as a turn the app named as running.
   */
  get since(): number | null {
    if (!this.running || this.given.some(({ at }) => at === null)) return null;
    return Math.min(...this.given.map(({ at }) => at!));
  }

  /** A message or a call is written to it at `at`. */
  gave(id: string | null, at: number | null): void {
    // The same number again is the same message, given when it first was.
    const before = id === null ? undefined : this.given.find((item) => item.id === id);
    if (id !== null) this.given = this.given.filter((item) => item.id !== id);
    this.given.push({ id, afterStop: this.stopped, at: before === undefined ? at : before.at });
  }

  /**
   * Its provider began a turn at `at`, or the app says that one runs, with `at` null: that turn
   * began before this process could see it.
   */
  began(at: number | null): void {
    if (!this.running) this.gave(null, at);
  }

  stop(): void {
    this.stopped = this.running;
    this.given = this.given.map(({ id, at }) => ({ id, afterStop: false, at }));
    this.taken = null;
  }

  /**
   * A turn this process was only told of ended on a core it replaced, which judged it
   * (`turns.ended`, pli_18bc49f9). What was given here is of a turn this process follows itself, so
   * it stays. Answers whether no turn runs now.
   */
  endedElsewhere(): boolean {
    if (this.given.every(({ id }) => id !== null)) return false;
    this.given = this.given.filter(({ id }) => id !== null);
    if (this.running) return false;
    this.stopped = false;
    this.taken = null;
    return true;
  }

  /** What ran was judged as ended, though no core had read its end. */
  judgedUnread(): void {
    this.unread = true;
  }

  /**
   * Whether the first of `ends` turns that ended now is one {@link judgedUnread} already judged. It
   * then closes nothing that was given since. `uptakes` counts the ends before each work the
   * provider took up, or is null when the provider shows none: an end after the provider took up
   * work is also of that work, as without this mark.
   */
  takesLateEnd(ends: number, uptakes: readonly number[] | null): boolean {
    if (!this.unread) return false;
    const tookUp = uptakes === null || uptakes.includes(0);
    if (tookUp || ends > 0) this.unread = false;
    if (tookUp || ends === 0) return false;
    // The provider wrote on before that end came, which looked like a turn it began by itself. The
    // app that says `unread` numbers every message, so what has no number is only that.
    this.given = this.given.filter(({ id }) => id !== null);
    if (!this.running) this.stopped = false;
    return true;
  }

  /** A turn of it ended; false when that was the turn the owner stopped, which says nothing more. */
  ended(end: SessionEnd<End>): boolean {
    this.taken = null;
    const { stopped, given } = this;
    const closed = this.closing(given);
    this.stopped = false;
    this.given = given.filter((item) => !closed.includes(item));
    if (!stopped) return true;
    const of = new Set(closed.map(({ id }) => id));
    if (this.running) this.taken = { of, next: this.given, end };
    return false;
  }

  /**
   * Its provider never got this message or call. Answers the end of a later message's turn that was
   * taken for the end of the turn this one would have been.
   */
  notGiven(id: string): SessionEnd<End> | null {
    this.given = this.given.filter((item) => item.id !== id);
    // Without what was before the stop, there is no stopped turn whose end is still to come.
    if (this.stopped && this.given.every(({ afterStop }) => afterStop)) this.stopped = false;
    const { taken } = this;
    if (taken?.of.delete(id) !== true || taken.of.size > 0) return null;
    this.taken = null;
    this.given = this.given.filter((item) => !taken.next.includes(item));
    // A still later message goes on with the same work, and the end of its turn speaks for both.
    return this.running ? null : taken.end;
  }
}
