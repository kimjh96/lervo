// Markers a Git hook leaves under a checkout's Git directory for the next Lervo call there to read:
// the failed-open marker (ADR-0687) and the pushed-heads marker (ADR-0789). They live in `lervo/`
// under the Git directory, which is not repository content, and each reader claims a marker by
// renaming it before it reads, so a line a hook appends meanwhile starts a new marker.
import { randomBytes } from "node:crypto";
import { lstat, readdir, readFile, rename } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

/**
 * The Git directory of the checkout `directory` is in, read from its `.git` entry without running
 * Git, since a hook path that runs on every tool call cannot spawn it. A linked worktree's `.git`
 * file names its own Git directory; `lervo/` is not a common path, so it stays there, as
 * `git rev-parse --git-path lervo` names it.
 */
export async function gitDirectory(directory: string): Promise<string | null> {
  for (let current = resolve(directory); ; current = dirname(current)) {
    const entry = resolve(current, ".git");
    const stats = await lstat(entry).catch(() => null);
    if (stats?.isDirectory() === true) return entry;
    if (stats?.isFile() === true) {
      const named = /^gitdir: (.+)$/mu.exec(await readFile(entry, "utf8").catch(() => ""));
      if (named === null) return null;
      const path = named[1]!.trim();
      return isAbsolute(path) ? path : resolve(current, path);
    }
    if (dirname(current) === current) return null;
  }
}

/** The directory for what Lervo keeps with a checkout, in that checkout's Git directory. */
export const lervoGitDirectory = (gitDirectory: string): string => resolve(gitDirectory, "lervo");

/** `git rev-parse --git-path lervo/<name>` for the checkout `directory` is in. */
export async function gitMarkerPath(directory: string, name: string): Promise<string | null> {
  const git = await gitDirectory(directory);
  return git === null ? null : resolve(lervoGitDirectory(git), name);
}

/** Digits of a claim's place, milliseconds since the epoch, zero-padded; it reads as a number. */
const CLAIM_PLACE_DIGITS = 13;

/**
 * The marker files named `name` in `directory` to read, in the order they were claimed, each
 * claimed first: the marker itself is renamed to a name of this reader's own,
 * `<name>.<place>.<pid>.<16 hex>`. Its place is the claim time in milliseconds, or one after the
 * newest place a stopped reader left, so a later claim always reads after an earlier one, even in
 * the same second (ADR-0795). Every line a file holds was appended before every line of a file
 * claimed after it, so reading the files in this order reads the lines in the order they were
 * written. A claim from before places, `<name>.<pid>.<16 hex>`, reads first, by the time it was
 * last appended to, which is before every line of a later claim.
 *
 * Only a file that is gone reads as none: a directory that is not there holds no markers, and a
 * marker another reader claimed first is its. Every other failure to list, stat, or rename rejects,
 * since a marker that is there but could not be claimed is not a marker that was never left
 * (pli_9d2785db); the caller decides what an unclaimed marker means.
 */
export async function claimMarkerFiles(directory: string, name: string): Promise<string[]> {
  const pattern = new RegExp(
    `^${name}\\.(?:(\\d{${CLAIM_PLACE_DIGITS},15})\\.)?\\d+\\.[a-f0-9]{16}$`,
    "u",
  );
  const names = (await readdir(directory).catch(markerGone)) ?? [];
  const left = await Promise.all(
    names.flatMap((found) => {
      const matched = pattern.exec(found);
      if (matched === null) return [];
      const place = matched[1] === undefined ? null : Number(matched[1]);
      const path = resolve(directory, found);
      return [
        lstat(path)
          .catch(markerGone)
          .then((stats) => ({ path, place, appended: stats?.mtimeMs ?? 0 })),
      ];
    }),
  );
  left.sort(
    (first, second) =>
      Number(first.place !== null) - Number(second.place !== null) ||
      (first.place ?? first.appended) - (second.place ?? second.appended) ||
      inOneOrder(first.path, second.path),
  );
  const claimed = left.map(({ path }) => path);
  if (!names.includes(name)) return claimed;
  const newest = left.at(-1)?.place ?? null;
  const place = Math.max(Date.now(), newest === null ? 0 : newest + 1);
  const own = resolve(
    directory,
    `${name}.${String(place).padStart(CLAIM_PLACE_DIGITS, "0")}.${process.pid}.${randomBytes(8).toString("hex")}`,
  );
  const renamed = await rename(resolve(directory, name), own).then(() => true, markerGone);
  return renamed === true ? [...claimed, own] : claimed;
}

/**
 * `null` for a marker file or directory that is not there, such as a file another reader claimed or
 * released first; any other failure is rethrown, since a marker that could not be read is not one
 * that is gone.
 */
export function markerGone(error: unknown): null {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
  throw error;
}
