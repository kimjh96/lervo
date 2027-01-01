// Releases before ADR-1214 kept each session's state as a file of its own. The first change of a
// session takes its file into the database and removes it; this removes those of sessions that
// never come back. It can go once no supported release can have written such a file for 30 days.
import { removeExpiredPrivateFiles } from "./private-directory.js";

/** Longer than any report of past days reads. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1_000;

/** Removes the files of `relative` that `mine` names and that nothing changed for 30 days. */
export function removeOldSessionRecordFiles(
  root: string,
  relative: string,
  mine: RegExp,
  now: Date,
): Promise<void> {
  return removeExpiredPrivateFiles(
    root,
    relative,
    mine,
    ({ modifiedAt }) => now.getTime() - modifiedAt >= KEPT_MS,
  );
}
