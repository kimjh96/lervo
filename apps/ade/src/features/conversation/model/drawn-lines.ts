// Which rows of an open conversation name their speaker (Lervo ADE rooms, "Speakers").

/**
 * Keeps, for each row the list holds, whether it shows a speaker line. A row keeps that until the
 * conversation is opened again: a second agent's first words and a page of history that told more
 * named every row said before, and the rows being read went 102 to 136 px down (Orin, pli_5dccd96e).
 *
 * The first row after one that lands between them in which someone speaks is the exception. Without
 * its line it would read as the words of the agent that came late, so it takes one, and never loses
 * one (Mira, pli_7345f16d). The owner's message or a notice of Lervo's may stand between the two: it
 * names nobody, so the row after it reads the same (Orin, pli_951cf0f2).
 */
export class DrawnLines {
  private rows: ReadonlyMap<string, boolean> = new Map();
  /** Each row whose line came with a new row before it, to that row. */
  private readonly cameWith = new Map<string, string>();

  /** Whether `row` is in the list without a line, so it may still take one. */
  lacks(row: string): boolean {
    return this.rows.get(row) === false;
  }

  /**
   * Which of `rows`, by their names in the list's order, show a line, and which of those took it with
   * a row before them, by that row. `changed` are those before which the speaker changes, as the
   * conversation would show them opened now, and `said` those in which someone speaks.
   */
  draw(
    rows: readonly string[],
    changed: ReadonlySet<string>,
    said: ReadonlySet<string>,
  ): { readonly lines: ReadonlySet<string>; readonly cameWith: ReadonlyMap<string, string> } {
    const drawn = new Map<string, boolean>();
    let late: string | null = null;
    for (const row of rows) {
      const shows = this.rows.get(row);
      const takes = changed.has(row) && (shows === undefined || late !== null);
      if (takes && shows === false && late !== null) this.cameWith.set(row, late);
      drawn.set(row, shows === true || takes);
      if (shows === undefined) late = late === null || said.has(row) ? row : late;
      else if (said.has(row)) late = null;
    }
    this.rows = drawn;
    const lines = new Set(rows.filter((row) => drawn.get(row)));
    return { lines, cameWith: new Map([...this.cameWith].filter(([row]) => lines.has(row))) };
  }
}
