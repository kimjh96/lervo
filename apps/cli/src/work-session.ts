// One session as the work link follows it (ADR-0700): what was given to it since its last turn ended,
// so that a message its provider never got can be taken out again, however late that is told.
import { newSessionTurn, type SessionTurn, type TurnMessages } from "./room-turn.js";

/**
 * How a turn ended, as it goes to the work room, with its messages that may name an agent or ended
 * an answer, its last words too ({@link SessionTurn}).
 */
export interface SessionEnd<End> extends TurnMessages {
  readonly end: End;
  readonly background: boolean;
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
  /** An end that was taken for the stopped turn's, and the messages that turn was made of. */
  private taken: {
    readonly of: Set<string | null>;
    /** What was given after the stop, and whose turn that end may have been. */
    readonly next: readonly Given[];
    readonly end: SessionEnd<End>;
  } | null = null;
  /**
   * Ends taken from this session's output and not judged yet. The session runs no turn once its end
   * comes, but its judgment waits behind the work queued before it; a call given meanwhile started a
   * new turn, and the late judgment then read that turn's calls as the ended turn's (pli_3c0801e7).
   */
  private unjudged = 0;

  get running(): boolean {
    return this.given.length > 0;
  }

  /** An end of it waits to be judged: nothing is given to it until that end is. */
  get judging(): boolean {
    return this.unjudged > 0;
  }

  /** An end of it waits to be judged; the answer says, once, that its judgment began. */
  endTaken(): () => void {
    this.unjudged += 1;
    let begun = false;
    return () => {
      if (begun) return;
      begun = true;
      this.unjudged -= 1;
    };
  }

  /** A turn runs that the owner did not stop. */
  get busy(): boolean {
    return this.running && !this.stopped;
  }

  /** Whether the message or call is among what its turn is of, or was taken to be. */
  holds(id: string): boolean {
    return this.given.some((item) => item.id === id) || this.taken?.of.has(id) === true;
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
