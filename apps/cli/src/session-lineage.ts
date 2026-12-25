// Whose work a session's turns are once another session continues it (ADR-0821).

/** Each continued session, by its ID, and the session that continues it. */
export type ContinuedSessions = ReadonlyMap<string, string>;

/**
 * Of `sessions`, the one that worked last, as `workedLast` knows it. A session that continues
 * another takes over its work: the turns of every session it continues count as its own, so it is
 * chosen over an older session before its first turn is recorded.
 */
export async function lastWorkedWithContinued(
  sessions: readonly string[],
  continued: ContinuedSessions,
  workedLast: (sessionIds: readonly string[]) => Promise<string | null>,
): Promise<string | null> {
  // By each session whose work counts, the one of `sessions` it counts for.
  const countsFor = new Map(sessions.map((sessionId) => [sessionId, sessionId]));
  // A map's walk reaches what is added during it, so a session continued by a continued one counts.
  for (const [sessionId, current] of countsFor)
    for (const [earlier, successor] of continued)
      if (successor === sessionId && !countsFor.has(earlier)) countsFor.set(earlier, current);
  const last = await workedLast([...countsFor.keys()]);
  return last === null ? null : (countsFor.get(last) ?? null);
}
