// Lervo's own copy of a checkout's Git index, which remembers what each directory held
// (ADR-1056). Git has to read every directory to name the untracked files, unless its index
// carries the untracked cache. The checkout's index is the owner's, so Lervo turns the cache on
// only in a copy, kept under `lervo/` in the checkout's Git directory, where it goes with the
// checkout. The copy is made again whenever the checkout's index changed.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { resolve } from "node:path";

import { lervoGitDirectory, markerGone } from "./git-directory-markers.js";

const DIRECTORY = "look-index";
const COPY = /^\d+-\d+-\d+-\d+\.index$/u;
const TEMPORARY = /^[a-f0-9]{16}\.tmp(?:\.lock)?$/u;
/**
 * A copy still being filled is younger; an older one was left by a process that ended. Its age is
 * read from its change time, since its write time is set to that of the index it was made from.
 */
const LEFT_AFTER_MS = 60_000;

/** The settings under which Git fills and reads the cache; they change no answer. */
const CACHE_SETTINGS = [
  "-c",
  "core.untrackedCache=true",
  // Git keeps the cache only for the listing its settings name.
  "-c",
  "status.showUntrackedFiles=all",
  // Git runs a hook of the owner's when it writes an index; this one is not theirs.
  "-c",
  "core.hooksPath=/dev/null",
  // A split index would leave its shared part beside the checkout's own.
  "-c",
  "core.splitIndex=false",
] as const;

/** One Git read of the checkout with an index of Lervo's in place of the checkout's own. */
export interface KeptIndexRead {
  readonly indexFile: string;
  readonly settings: readonly string[];
  /**
   * Whether Git writes what it learned into `indexFile`. A Git that may write does so in each
   * submodule it looks into as well, where the index is the owner's, so it must look into none.
   */
  readonly fills: boolean;
}

type ReadWith = (index: KeptIndexRead) => Promise<string>;

const identity = async (path: string) => {
  const { ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
  return [ino, size, mtimeNs, ctimeNs].join("-");
};

/**
 * Removes the copies of earlier indexes, and what a process that ended left behind. A file another
 * look removed first is gone as it should be; any other failure rejects.
 */
async function removeOthers(directory: string, own: string): Promise<void> {
  const oldest = Date.now() - LEFT_AFTER_MS;
  for (const name of await readdir(directory)) {
    const path = resolve(directory, name);
    const left = COPY.test(name)
      ? name !== own
      : TEMPORARY.test(name) && ((await lstat(path).catch(markerGone))?.ctimeMs ?? oldest) < oldest;
    if (left) await rm(path, { force: true });
  }
}

/** Reads with a new copy, which Git fills on the way, and keeps it for the reads after this one. */
async function fill(
  source: string,
  directory: string,
  name: string,
  read: ReadWith,
): Promise<string | null> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // A link would take the copies, and their removal, outside the Git directory.
  if (!(await lstat(directory)).isDirectory()) return null;
  // Before the new copy is made: where the earlier ones cannot be removed, none is added to them.
  await removeOthers(directory, name);
  const temporary = resolve(directory, `${randomBytes(8).toString("hex")}.tmp`);
  try {
    const written = Math.floor((await stat(source)).mtimeMs / 1_000);
    await copyFile(source, temporary, constants.COPYFILE_FICLONE);
    // Git reads a file again when it is as new as the index. A copy with a later time would hide a
    // file changed in the second the index was written.
    await utimes(temporary, written, written);
    const started = Math.floor(Date.now() / 1_000);
    const answer = await read({ indexFile: temporary, settings: CACHE_SETTINGS, fills: true });
    // For the same reason: a directory may have changed after Git read it and before Git wrote.
    await utimes(temporary, started, started);
    await rename(temporary, resolve(directory, name));
    return answer;
  } finally {
    await rm(temporary, { force: true });
    await rm(`${temporary}.lock`, { force: true });
  }
}

/**
 * The answer of `read` with Lervo's copy of the index of the checkout whose Git directory is
 * `gitDirectory`, or null when no copy could be used: the caller then reads without one. A read
 * stopped at its time limit rejects, since its time is spent.
 */
export async function readWithKeptIndex(
  gitDirectory: string,
  read: ReadWith,
): Promise<string | null> {
  const source = resolve(gitDirectory, "index");
  const directory = resolve(lervoGitDirectory(gitDirectory), DIRECTORY);
  try {
    const name = `${await identity(source)}.index`;
    const kept = resolve(directory, name);
    const before = await identity(kept).catch(() => null);
    if (before === null) return await fill(source, directory, name, read);
    const answer = await read({ indexFile: kept, settings: CACHE_SETTINGS, fills: false });
    // Git takes an index that is gone for an empty one, so a copy removed meanwhile proves nothing.
    return (await identity(kept)) === before ? answer : null;
  } catch (error) {
    if ((error as { killed?: unknown }).killed === true) throw error;
    return null;
  }
}
