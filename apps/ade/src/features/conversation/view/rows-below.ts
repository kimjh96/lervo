/** A row as the virtualizer places it, counted from the list's end: index 0 is the newest. */
interface Placed {
  readonly key: unknown;
  readonly start: number;
}

/**
 * How much the rows below the newest row two placements share changed in height: positive for rows
 * that landed below it, negative for rows the window dropped from below it. Placements that share no
 * newest row, as when the newest page replaces the window, change nothing here.
 */
export function rowsBelowChange(was: readonly Placed[], now: readonly Placed[]): number {
  const wasNewest = was[0];
  const nowNewest = now[0];
  if (wasNewest === undefined || nowNewest === undefined || wasNewest.key === nowNewest.key)
    return 0;
  const landed = now.findIndex((row) => row.key === wasNewest.key);
  if (landed !== -1) return (now[landed]?.start ?? nowNewest.start) - nowNewest.start;
  const dropped = was.findIndex((row) => row.key === nowNewest.key);
  return dropped === -1 ? 0 : wasNewest.start - (was[dropped]?.start ?? wasNewest.start);
}

/** The part of the virtualizer the rows below the reader move: its placements and its offset. */
interface Placing {
  readonly measurementsCache: readonly Placed[];
  scrollOffset: number | null;
  getTotalSize(): number;
}

/**
 * Owns the move the rows below the reader owe the view. Rows landing below shift every newer
 * index, so the range a render mounts must already stand at the moved offset: from the offset
 * before, it mounted the newer rows in the reader's place and unmounted the rows they read until
 * the scroll came back. `place` moves the virtualizer's offset in the render, before it reads its
 * rows, and `owed` gives the commit the same move for the view, before the frame paints.
 */
export class RowsBelow {
  #was: readonly Placed[] = [];
  #owed = 0;

  /** Moves the offset by this render's change; at the live end nothing moves. */
  place(list: Placing, live: boolean): void {
    // The total size lays out this render's rows, which brings the placements up to them.
    list.getTotalSize();
    const now = list.measurementsCache;
    // The placements are a new array only when the rows or their sizes change, so a render
    // repeated over the same rows moves nothing twice.
    if (now === this.#was) return;
    const change = live ? 0 : rowsBelowChange(this.#was, now);
    this.#was = now;
    if (change === 0 || list.scrollOffset === null) return;
    list.scrollOffset += change;
    this.#owed += change;
  }

  /** The move the offset took that the view has not taken yet, and no more after it. */
  owed(): number {
    const by = this.#owed;
    this.#owed = 0;
    return by;
  }
}
