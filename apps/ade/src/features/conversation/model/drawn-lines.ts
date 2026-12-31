// Which rows of an open conversation name their speaker (Lervo ADE rooms, "Speakers").

/**
 * Keeps, for each row the list holds, whether it shows a speaker line. A row keeps that until the
 * conversation is opened again: a second agent's first words and a page of history that told more
 * named every row said before, and the rows being read went 102 to 136 px down (Orin, pli_5dccd96e).
 *
 * The row right after one that lands between them is the exception. Without its line it would read
 * as the words of the agent that came late, so it takes one, and never loses one (Mira,
 * pli_7345f16d).
 */
export class DrawnLines {
  private rows: ReadonlyMap<string, boolean> = new Map();

  /**
   * Which of `rows`, by item ID in the list's order, show a line. `changed` are those before which
   * the speaker changes, as the conversation would show them opened now.
   */
  draw(rows: readonly string[], changed: ReadonlySet<string>): Set<string> {
    const drawn = new Map<string, boolean>();
    let afterNew = false;
    for (const row of rows) {
      const shows = this.rows.get(row);
      const takes = changed.has(row) && (shows === undefined || afterNew);
      drawn.set(row, shows === true || takes);
      afterNew = shows === undefined;
    }
    this.rows = drawn;
    return new Set(rows.filter((row) => drawn.get(row)));
  }
}
