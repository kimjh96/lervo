// What waits for a session's conversation to load (Lervo ADE rooms, "Routing"). A decoder that
// opens again answers before its conversation is read, so a turn can end, and the owner can
// speak, while the core does not know yet whose session it is.
import type { EndedTurn } from "./room-turn.js";

/** A session's newest turn end, and the owner's turns its turns ended with unchecked. */
export interface LateTurn {
  readonly ended: EndedTurn | null;
  readonly owner: readonly string[];
}

export class LateTurns {
  private readonly late = new Map<string, LateTurn>();

  /** Keeps a turn end, and the owner's turns it leaves unchecked, until the conversation loads. */
  wait(sessionId: string, ended: EndedTurn | null, owner: readonly string[]): void {
    const earlier = this.late.get(sessionId);
    this.keep(sessionId, {
      ended: ended ?? earlier?.ended ?? null,
      owner: [...(earlier?.owner ?? []), ...owner],
    });
  }

  private keep(sessionId: string, late: LateTurn): void {
    if (late.ended === null && late.owner.length === 0) this.late.delete(sessionId);
    else this.late.set(sessionId, late);
  }

  has(sessionId: string): boolean {
    return this.late.has(sessionId);
  }

  /** What waited for the session, which waits no longer. */
  take(sessionId: string): LateTurn | undefined {
    const late = this.late.get(sessionId);
    this.late.delete(sessionId);
    return late;
  }

  /** The delivered turn `mentionId` was read from its transcript, which speaks for its end. */
  recovered(sessionId: string, mentionId: string): void {
    const late = this.late.get(sessionId);
    if (late?.ended?.receipt?.mentionId !== mentionId) return;
    this.keep(sessionId, { ended: null, owner: late.owner });
  }

  forget(sessionId: string): void {
    this.late.delete(sessionId);
  }
}
