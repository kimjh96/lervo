// The ends of a session that wait to be judged (ADR-0700). A session runs no turn once its end comes,
// but the end's judgment waits behind the work queued before it; a call given meanwhile started a new
// turn, and the late judgment then read that turn's calls as the ended turn's (pli_3c0801e7). The
// count is kept by session ID, not on the followed session: an end cut off when its process exits
// comes after the link stops following the session, and the next call may still go to that ID
// (Orin, #1823).

/** The ends of each session taken and not judged yet. */
export class UnjudgedEnds {
  private readonly counts = new Map<string, number>();

  /** An end of the session waits to be judged; the answer says, once, that its judgment began. */
  taken(sessionId: string): () => void {
    this.counts.set(sessionId, (this.counts.get(sessionId) ?? 0) + 1);
    let begun = false;
    return () => {
      if (begun) return;
      begun = true;
      const left = (this.counts.get(sessionId) ?? 1) - 1;
      if (left > 0) this.counts.set(sessionId, left);
      else this.counts.delete(sessionId);
    };
  }

  /** Whether an end of the session waits to be judged: nothing is given to it until that end is. */
  judging(sessionId: string): boolean {
    return this.counts.has(sessionId);
  }
}
