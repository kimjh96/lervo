/**
 * ADR-0978: the provider calls convergence may make in one resident turn. One reviewed batch of
 * three documents takes two generation calls, since at most two documents share one, and one
 * review. The bound belongs to the host, not to a repository's delegation, because every other
 * repository waits for the full cycle while a turn holds it.
 */
export const CONVERGENCE_CALLS_PER_TURN = 3;

/**
 * Runs one part of a turn, convergence or the reserved freshness preparation (ADR-1025), with its
 * own calls while the call it shares with the rest of the turn is left. What it spends is taken
 * from the shared call too, so document upkeep still makes no call in a turn where an earlier part
 * made one (ADR-0881).
 */
export async function withTurnCalls<T>(
  shared: { remaining: number },
  maximumCalls: number,
  run: (calls: { remaining: number }) => Promise<T>,
): Promise<T> {
  const offered = shared.remaining > 0 ? maximumCalls : 0;
  const calls = { remaining: offered };
  try {
    return await run(calls);
  } finally {
    shared.remaining = Math.max(0, shared.remaining - (offered - calls.remaining));
  }
}
