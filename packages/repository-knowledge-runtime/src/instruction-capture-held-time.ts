// How long a held item stays, in the capture state and as a held-rule file alike. Only time takes one
// away, never how many there are, and never before the lists said for seven days that it goes.
import type { HeldCapture } from "./instruction-capture-state.js";

const DAY_MILLISECONDS = 24 * 3_600_000;
const HELD_DAYS = 30;
/** How long the lists say an item is about to go before it goes. */
const LEAVING_DAYS = 7;
/** How long a held item stays, and how long the record of a closed one does, counted from its close. */
export const HELD_RETENTION_MILLISECONDS = HELD_DAYS * DAY_MILLISECONDS;

/**
 * When an item's 30 days as held began: when it was reopened, or else when it was captured. Its
 * `capturedAt` always stays when the owner's words were first captured.
 */
function heldSince(entry: HeldCapture): number {
  return Date.parse(entry.reopenedAt ?? entry.capturedAt);
}

/**
 * The item as it is held at `now`: itself, with `removeAfter` once its last seven days begin, or
 * `null` when that time has passed. A host that ran nothing for a month marks an item first and
 * removes it a week later.
 */
export function heldAt(entry: HeldCapture, now: Date): HeldCapture | null {
  const at = now.getTime();
  if (entry.removeAfter !== undefined) return at >= Date.parse(entry.removeAfter) ? null : entry;
  const leaving = LEAVING_DAYS * DAY_MILLISECONDS;
  const end = heldSince(entry) + HELD_RETENTION_MILLISECONDS;
  if (at < end - leaving) return entry;
  return { ...entry, removeAfter: new Date(Math.max(end, at + leaving)).toISOString() };
}
