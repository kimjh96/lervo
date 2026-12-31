/**
 * One line that went in between lines an open conversation already showed (Lervo ADE rooms, "The
 * record of late lines"). It holds times, flags, and a way in, never a word or an identifier.
 */
export interface LateLine {
  /** The time of day it reached the interface. */
  readonly atMs: number;
  /** How long after it was made that was, or null where nothing tells. */
  readonly lateMs: number | null;
  /** Whether it came live while the person watched; otherwise a page brought it. */
  readonly arrived: boolean;
  /** Whether it is the person's own message. */
  readonly own: boolean;
  /** How long it waited for its place to leave the view; 0 for one that went in at once. */
  readonly waitedMs: number;
  /**
   * Where its place was as it went in; that a row it waited beside left the list, which let it in;
   * or that it left the list itself before that.
   */
  readonly went: "above" | "below" | "end" | "jump" | "unseen" | "parted" | "gone";
}

/** How many lines came into open conversations since the last count, the late ones included. */
export interface LinesCounted {
  readonly atMs: number;
  readonly arrived: number;
  readonly read: number;
}

/** Keeps the late lines and the count of all lines on this computer. */
export interface LateLineLog {
  record(late: readonly LateLine[], counted: LinesCounted | null): void;
}
