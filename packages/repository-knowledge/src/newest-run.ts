/** The most members a run may hold, and the most content bytes. */
export interface RunBounds {
  maximumEvents: number;
  maximumBytes: number;
}

/**
 * Where the longest run that ends at `end` and fits `bounds` starts, over members in one unbroken
 * order from `oldest`; `end + 1` when the member at `end` alone does not fit. A member too large
 * for the byte bound ends the run.
 */
export function newestRunStart(
  sizeOf: (position: number) => number,
  span: { oldest: number; end: number },
  bounds: RunBounds,
): number {
  let bytes = 0;
  let start = span.end + 1;
  while (start > span.oldest && span.end + 1 - start < bounds.maximumEvents) {
    bytes += sizeOf(start - 1);
    if (bytes > bounds.maximumBytes) break;
    start -= 1;
  }
  return start;
}
