// The idle timer allowlist's file and what a change to it names. It needs no installed package, so a
// CI job that installs no dependency can read the allowlist too.
import { changedEntryPaths } from "./path-entry-list.mjs";

export const IDLE_TIMER_ALLOWLIST = "scripts/quality/idle-timer-allowlist.json";

/**
 * The source paths whose entries differ between two allowlist texts, or null when the difference
 * can reach other paths, such as another folder in `scope`.
 */
export function changedIdleTimerPaths(before, after) {
  return changedEntryPaths(before, after, "entries");
}
