// The turn ends the work room holds while what their turn started still runs (pli_5258517c): when
// each arrived, whether that recorded its wait (pli_cd30d7e1), and what its mentions line said
// (pli_9b55c606). Memory only: the records keep the wait, and a restart loses only the end. One that
// could not be saved holds no calls (pli_809926fe).
import type { BackedName } from "@lervo/repository-knowledge";

import type { RoomContext } from "./room-delivery.js";
import type { EndedWorkTurn } from "./work-room.js";
import type { TurnEndPart } from "./work-room-turn-end.js";

interface HeldEnd {
  readonly ended: EndedWorkTurn;
  readonly at: string;
  /** The session's conversation as the end arrived, to judge it before a call (pli_76a1a262). */
  readonly context: RoomContext;
  /** Its names part recorded that the turn waits for what it started. */
  waited: boolean;
  /** A part of it could not be saved: it no longer holds the session's calls (pli_809926fe). */
  unsaved?: true;
  /** What its line said when it arrived; none when its names were not saved. */
  said?: readonly BackedName[];
}

/** What a part of a turn's end is saved with ({@link saveTurnEnd}). */
export interface HeldEndInput {
  readonly earlier?: readonly BackedName[];
  readonly since: string | null;
}

export class HeldEnds {
  private readonly ends = new Map<string, HeldEnd>();

  /** The session's turn ended while what it started runs; it replaces an end held before. */
  hold(sessionId: string, ended: EndedWorkTurn, at: string, context: RoomContext): void {
    const startedMs = this.startOf(sessionId, ended);
    const answered = this.answeredBy(sessionId, ended);
    this.ends.set(sessionId, {
      ended: { ...ended, startedMs, answered },
      at,
      context,
      waited: false,
    });
  }

  /**
   * The owner's messages the turn `ended` ends answered, those of an end held before it too: each is
   * read from the transcript once, at the first end after it.
   */
  answeredBy(sessionId: string, ended: EndedWorkTurn): readonly string[] {
    return [...new Set([...(this.get(sessionId)?.answered ?? []), ...(ended.answered ?? [])])];
  }

  /** When the turn `ended` ends began: an end held before it is of the same turn, which goes on. */
  startOf(sessionId: string, ended: EndedWorkTurn): number | null {
    return (this.get(sessionId) ?? ended).startedMs;
  }

  /** The held ends that hold their session's calls ({@link holdsCalls}), with their sessions. */
  holdingCalls(): { sessionId: string; ended: EndedWorkTurn; context: RoomContext }[] {
    return [...this.ends]
      .filter(([sessionId]) => this.holdsCalls(sessionId))
      .map(([sessionId, { ended, context }]) => ({ sessionId, ended, context }));
  }

  get(sessionId: string): EndedWorkTurn | undefined {
    return this.ends.get(sessionId)?.ended;
  }

  /**
   * Whether the session's calls wait for its held end. Not when the records hold its wait: rule 2
   * does not judge that end, so a call goes to the session where its agent works now, and the end
   * of what the turn started still wakes the record that waits (pli_98646d07).
   */
  holdsCalls(sessionId: string): boolean {
    const held = this.ends.get(sessionId);
    return held !== undefined && !held.waited && held.unsaved !== true;
  }

  /**
   * Saves a part of the session's held end. When that fails, the end stays, so a later try is the
   * same turn's, but its calls go out: nothing else would ever let them, and the agent would sit
   * idle with work while the owner was told only that the end was not saved (pli_809926fe).
   */
  async saving(sessionId: string, save: () => Promise<void>): Promise<void> {
    try {
      await save();
    } catch (error) {
      const held = this.ends.get(sessionId);
      if (held !== undefined) held.unsaved = true;
      throw error;
    }
  }

  /**
   * What a part of the session's end is saved with. Its names part starts the wait from when it
   * arrived; its held part is judged against that wait only when one was recorded, and corrects
   * only a line that went out.
   */
  inputOf(sessionId: string, part: TurnEndPart): HeldEndInput {
    const held = this.ends.get(sessionId);
    if (held === undefined || part === "whole") return { since: null };
    if (part === "names") return { since: held.at };
    return {
      since: held.waited ? held.at : null,
      ...(held.said === undefined ? {} : { earlier: held.said }),
    };
  }

  /** What the names part of the session's held end wrote. */
  namesSaved(sessionId: string, said: readonly BackedName[] | null, waited: boolean): void {
    const held = this.ends.get(sessionId);
    if (held === undefined) return;
    held.waited = waited;
    if (said !== null) held.said = said;
  }

  drop(sessionId: string): void {
    this.ends.delete(sessionId);
  }
}
