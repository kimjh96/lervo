// The one writer at a time of a small private file that several processes read whole and write
// back, such as the hosted launch records. The core link and each launch run in different processes;
// without the lock, two overlapping writes lose one of them, such as a member's launch record.
import { withSqliteFileLock } from "@lervo/sqlite-connection";

/**
 * Runs `update` while holding the lock beside `path`. It waits asynchronously, so a core link
 * that waits never blocks its other sessions, and throws when the wait runs out: after `waitMs`
 * when given, such as a hook's time left, else the lock's own limit.
 */
export function withPrivateFileLock<T>(
  path: string,
  update: () => Promise<T>,
  options: { readonly waitMs?: number } = {},
): Promise<T> {
  return withSqliteFileLock(`${path}.lock`, update, options);
}
