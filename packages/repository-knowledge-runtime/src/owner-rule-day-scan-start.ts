// ADR-0855 section 6, ADR-0875: where a day's event scan may start. Events are listed only from the
// oldest, so a scan starts after the newest event an earlier report's scan saw, and its cost
// follows the events since then, not the store's whole history.
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many earlier days' reports may name where a scan starts; past them it reads the store from its start. */
const SCAN_START_DAYS = 7;

/** When an earlier report was read, and the newest event its scan saw. */
export interface EarlierDayScan {
  readAt: string;
  throughSeq: number | null;
}

/**
 * The sequence number the scan of `day` may start after: the newest event of an earlier report's
 * scan that was read before `before`. Every event the day counts was appended at or after its own
 * time, so after that one. A report that does not read, or names no scan, is passed over.
 */
export async function ownerRuleDayScanStart(
  day: string,
  before: number,
  earlierScan: (day: string) => Promise<EarlierDayScan | null>,
): Promise<number> {
  const start = Date.parse(`${day}T00:00:00.000Z`);
  let afterSeq = 0;
  for (let back = 1; back <= SCAN_START_DAYS; back += 1) {
    const earlier = new Date(start - back * DAY_MS).toISOString().slice(0, 10);
    const scan = await earlierScan(earlier).catch(() => null);
    if (scan === null || scan.throughSeq === null) continue;
    if (Date.parse(scan.readAt) < before) afterSeq = Math.max(afterSeq, scan.throughSeq);
  }
  return afterSeq;
}

/** A failed read's code, or its name: never its message, which may carry a path. */
export function dayScanFailure(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code !== "") return code;
  return error instanceof Error ? error.name : "unknown";
}
