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

  get running(): boolean {
    return this.given.length > 0;
  }

  /** A turn runs that the owner did not stop. */
  get busy(): boolean {
    return this.running && !this.stopped;
  }

  /** Whether the message or call is among what its turn is of, or was taken to be. */
  holds(id: string): boolean {
    return this.given.some((item) => item.id === id) || this.taken?.of.has(id) === true;
  }

  /** A message or a call is written to it. */
  gave(id: string | null): void {
    // The same number again is the same message.
    if (id !== null) this.given = this.given.filter((item) => item.id !== id);
    this.given.push({ id, afterStop: this.stopped });
  }

  /** Its provider began a turn, or the app says that one runs. */
  began(): void {
    if (!this.running) this.gave(null);
  }

  stop(): void {
    this.stopped = this.running;
    this.given = this.given.map(({ id }) => ({ id, afterStop: false }));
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
    this.stopped = false;
    this.given = stopped ? given.filter(({ afterStop }) => afterStop) : [];
    if (!stopped) return true;
    const of = new Set(given.filter(({ afterStop }) => !afterStop).map(({ id }) => id));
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
