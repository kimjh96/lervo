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
