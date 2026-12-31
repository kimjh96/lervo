// Which lines of an open conversation wait to go in between lines being read (Lervo ADE rooms, "A
// line that comes late").

/**
 * Where the reader stands: at the live end; on a scroll that has not come to rest; or at rest above
 * the end, with the rows whose upper edge is in view, by name (`rowOf`).
 */
export type ReadersPlace = "end" | "moving" | ReadonlySet<string>;

const NONE: ReadonlySet<string> = new Set();

/**
 * Holds back a line whose place lies between two lines in view while the reader is above the live
 * end. Put in, it pushed the lines being read by 78.6 to 112.6 px (pli_f4815c69). It goes in once
 * its place has left the view and the scroll rests, or the reader comes to the end (`stands`), or
 * goes there by a jump or a message they send (`letIn`). While a scroll moves, any line between two
 * others waits, since its place may be in view as the scroll ends.
 *
 * A line can also name a row further down, past the owner's message or a notice (`DrawnLines`). That
 * name opens over its row's words, so the line waits while the edge above that row is in view too.
 *
 * Only a line that comes between two rows that stood next to each other waits: what comes before
 * the first row or after the last pushes nothing, and what takes the place of a row that left is no
 * new line.
 */
export class WaitingLines {
  private listed: readonly string[] = [];
  /** Each line that waits, by its row's name, to the rows whose upper edges it would open space at. */
  private waiting: ReadonlyMap<string, readonly string[]> = new Map();
  private place: ReadersPlace = "end";
  /** Whether the lines that go in next do so with a jump, which shows the end whole. */
  private jumps = false;
  /** Whether the reader comes to the end next by a jump that still reads the newest page. */
  private jumpsNext = false;
  private entered: ReadonlySet<string> = NONE;

  /**
   * Which of `rows`, by their names in the timeline's order, wait, and which have just gone in at the
   * live end after a wait, where they arrive as any line does. `names` tells the row a line that goes
   * in right before a row would name.
   */
  admit(
    rows: readonly string[],
    names: (before: string) => string | undefined = () => undefined,
  ): {
    readonly waits: ReadonlySet<string>;
    readonly entered: ReadonlySet<string>;
  } {
    const stood = new Map(this.listed.map((row, at) => [row, at]));
    const waiting = new Map<string, readonly string[]>();
    let before: number | undefined;
    let fresh: string[] = [];
    for (const row of rows) {
      const at = stood.get(row);
      if (at === undefined) {
        fresh.push(row);
        continue;
      }
      if (fresh.length > 0 && before !== undefined && at === before + 1) {
        const named = names(row);
        const opens = named === undefined ? [row] : [row, named];
        if (this.isRead(opens)) for (const line of fresh) waiting.set(line, opens);
      }
      before = at;
      fresh = [];
    }
    const wentIn = rows.filter((row) => this.waiting.has(row) && !waiting.has(row));
    if (wentIn.length > 0)
      this.entered = this.place === "end" && !this.jumps ? new Set(wentIn) : NONE;
    this.waiting = waiting;
    this.listed = waiting.size === 0 ? rows : rows.filter((row) => !waiting.has(row));
    return { waits: new Set(waiting.keys()), entered: this.entered };
  }

  /** Takes where the reader stands now. Answers whether that changes what `admit` said. */
  stands(place: ReadersPlace): boolean {
    this.place = place;
    this.jumps = place === "end" && this.jumpsNext;
    if (place === "end") this.jumpsNext = false;
    const arrived = place !== "end" && this.entered.size > 0;
    if (arrived) this.entered = NONE;
    return arrived || [...this.waiting.values()].some((opens) => !this.isRead(opens));
  }

  /**
   * Lets every line in, as the reader goes to the end or asks to see one. Where the end is not in the
   * window yet (`reaches`), they go in once the jump has read it. Answers whether one goes in now.
   */
  letIn(reaches: boolean): boolean {
    if (this.waiting.size === 0) return false;
    if (!reaches) {
      this.jumpsNext = true;
      return false;
    }
    this.place = "end";
    this.jumps = true;
    return true;
  }

  /** Whether the place right before any of `rows` may be one being read. */
  private isRead(rows: readonly string[]): boolean {
    const { place } = this;
    return place !== "end" && (place === "moving" || rows.some((row) => place.has(row)));
  }
}
