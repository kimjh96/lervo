import { invoke } from "@tauri-apps/api/core";

import type { LateLine, LateLineLog, LinesCounted } from "../../ports/late-lines";

/** The most late lines the shell takes in one call; more are counted as dropped. */
const AT_ONCE = 64;

/**
 * Late lines, and how many lines came in all, through the shell, which appends them to a bounded
 * log. What the shell could not write is not lost from the counts: the next call brings the lines
 * of all, and how many late ones are missing.
 */
export function shellLateLines(): LateLineLog {
  let dropped = 0;
  let owed: LinesCounted | null = null;
  return {
    record(late, counted) {
      const lines: readonly LateLine[] = late.slice(0, AT_ONCE);
      const brought = {
        late: lines,
        counted: added(owed, counted),
        dropped: dropped + late.length - lines.length,
      };
      dropped = 0;
      owed = null;
      invoke("record_late_lines", brought).catch((error: unknown) => {
        // The code is what the shell answered; the next call tells the log what is missing.
        console.warn("record_late_lines", error);
        dropped += brought.dropped + lines.length;
        owed = added(brought.counted, owed);
      });
    },
  };
}

function added(one: LinesCounted | null, other: LinesCounted | null): LinesCounted | null {
  if (one === null || other === null) return one ?? other;
  return {
    atMs: Math.max(one.atMs, other.atMs),
    arrived: one.arrived + other.arrived,
    read: one.read + other.read,
  };
}
