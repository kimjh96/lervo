// The one writer at a time of a small private file that several processes read whole and write
// back: the pending sends (ADR-0670) and the hosted launch records. `lervo workspace send`, the
// core link, and each launch run in different processes; without the lock, two overlapping writes
// lose one of them, such as a send still waiting for delivery or a member's launch record.
import { withSqliteFileLock } from "@lervo/sqlite-connection";

/**
 * Runs `update` while holding the lock beside `path`. It waits asynchronously, so a core link
 * that waits never blocks its other sessions, and throws when the wait runs out.
 */
export function withPrivateFileLock<T>(path: string, update: () => Promise<T>): Promise<T> {
  return withSqliteFileLock(`${path}.lock`, update);
}
