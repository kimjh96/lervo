// Which lines of an open conversation wait to go in between lines being read (Lervo ADE rooms, "A
// line that comes late").

/**
 * Where the reader stands: at the live end; on a scroll that has not come to rest; or at rest above
 * the end, with the rows whose upper edge is in view, by name (`rowOf`).
 */
export type ReadersPlace = "end" | "moving" | ReadonlySet<string>;

const NONE: ReadonlySet<string> = new Set();

/**
 * How a line went into a list that already stood: `last`, after every other line. Any other came
 * late, between two lines. Then it `waits`, or it went in where its place was above or below the
 * view, as the reader stood at the end, or by a jump there. `unseen` is a place that cannot be told
 * from the view, since no row's edge is in it. A line that waited goes in as `parted` when a row it
 * waited beside leaves the list, wherever the reader stands. It can also leave the list first
 * (`gone`), as when the conversation is read anew.
 */
export type WentIn = "last" | "waits" | WentInLate;
type WentInLate = "above" | "below" | "end" | "jump" | "unseen" | "parted" | "gone";

/** One such step of a line, by its row's name. */
export interface LineStep {
  readonly row: string;
  readonly went: WentIn;
}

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
  /** What `admit` did since it was last asked (`steps`). */
  private done: LineStep[] = [];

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
    /** How each line that waited goes in now, where the rows on both sides of it still stand. */
    const ways = new Map<string, WentIn>();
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
        const read = this.isRead(opens);
        if (read) for (const line of fresh) waiting.set(line, opens);
        const went = read ? "waits" : this.wayIn(at);
        for (const line of fresh)
          if (this.waiting.has(line)) ways.set(line, went);
          else this.done.push({ row: line, went });
      }
      before = at;
      fresh = [];
    }
    if (before !== undefined)
      for (const row of fresh) if (!this.waiting.has(row)) this.done.push({ row, went: "last" });
    if (this.waiting.size > 0) {
      const here = new Set(rows);
      for (const row of this.waiting.keys())
        if (!here.has(row)) this.done.push({ row, went: "gone" });
    }
    const wentIn = rows.filter((row) => this.waiting.has(row) && !waiting.has(row));
    for (const row of wentIn) this.done.push({ row, went: ways.get(row) ?? "parted" });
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

  /** What lines did since this was last asked, for the record of late lines. */
  steps(): readonly LineStep[] {
    const { done } = this;
    if (done.length > 0) this.done = [];
    return done;
  }

  /** How a line goes in right before the row that stood at `at`, whose edge is not in view. */
  private wayIn(at: number): WentIn {
    const { place } = this;
    if (typeof place === "string") return this.jumps ? "jump" : "end";
    const inView = this.listed.findIndex((row) => place.has(row));
    if (inView < 0) return "unseen";
    return at < inView ? "above" : "below";
  }

  /** Whether the place right before any of `rows` may be one being read. */
  private isRead(rows: readonly string[]): boolean {
    const { place } = this;
    return place !== "end" && (place === "moving" || rows.some((row) => place.has(row)));
  }
}
