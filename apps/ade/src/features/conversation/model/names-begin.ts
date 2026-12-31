// Where a conversation starts to name its speakers (Lervo ADE rooms, "Speakers").

/**
 * Names begin at the first row another agent says or does, since the speaker never changed before
 * it. An open conversation keeps what it knew when it drew its rows: a page of history that tells
 * more neither names nor unnames a row already there, which would move the rows being read. They
 * all took names as a second agent spoke, 102 to 136 px at once (Orin, pli_5dccd96e).
 */
export class NamesBegin {
  /** When the first row that took part in naming was made. */
  private firstMs: number | undefined;
  /** When the last row before that was made. */
  private aloneUntilMs: number | undefined;

  /**
   * Whether the row made `atMs` stands where names have begun by what was drawn before. `earlier`
   * says that another agent spoke before the rows given now, or may have.
   */
  begun(atMs: number, earlier: boolean): boolean {
    if (earlier && this.aloneUntilMs === undefined) return true;
    if (this.firstMs !== undefined) return atMs >= this.firstMs;
    return earlier && this.aloneUntilMs !== undefined && atMs > this.aloneUntilMs;
  }

  /** Keeps what was drawn: the times of the last row without names and of the first with them. */
  drew(aloneUntilMs: number | undefined, firstMs: number | undefined): void {
    this.aloneUntilMs = latest(this.aloneUntilMs, aloneUntilMs);
    this.firstMs = earliest(this.firstMs, firstMs);
  }
}

function latest(known: number | undefined, drawn: number | undefined): number | undefined {
  return known === undefined || drawn === undefined ? (known ?? drawn) : Math.max(known, drawn);
}

function earliest(known: number | undefined, drawn: number | undefined): number | undefined {
  return known === undefined || drawn === undefined ? (known ?? drawn) : Math.min(known, drawn);
}
