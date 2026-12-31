// ADR-0610: `reset --keep` judges a path by the index, so it refuses a file that already holds
// exactly what the move would write there but was never staged. This finds those files by content
// and gives only their index entries the target's, which lets the same `reset --keep` pass. No file
// is written, and one path that differs leaves everything as it is.
import { copyFile, mkdir, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { LocalBaseGitError, localBaseGit } from "./local-base-git.js";

/** What Git records for one path: its mode and object, or `ABSENT_MODE` when it has none. */
interface Entry {
  mode: string;
  object: string;
}

export interface Change {
  path: string;
  before: Entry;
  after: Entry;
}

export const ABSENT_MODE = "000000";

const sameEntry = (left: Entry, right: Entry) =>
  left.mode === right.mode && (left.mode === ABSENT_MODE || left.object === right.object);

/** The changes of `git diff-tree --raw -z` or `git diff-index --raw -z`, without renames. */
function rawChanges(output: string): Change[] {
  const fields = output.split("\0");
  const changes: Change[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [before, after, beforeObject, afterObject] = fields[index]!.slice(1).split(" ");
    changes.push({
      path: fields[index + 1]!,
      before: { mode: before!, object: beforeObject! },
      after: { mode: after!, object: afterObject! },
    });
  }
  return changes;
}

/** What an index holds where it differs from `head`, by path. */
async function indexChanges(root: string, head: string, env?: NodeJS.ProcessEnv) {
  const output = await localBaseGit(
    root,
    ["diff-index", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", head],
    env === undefined ? {} : { env },
  );
  return new Map(rawChanges(output).map((change) => [change.path, change]));
}

/**
 * What the files at `paths` would be as index entries, where they differ from `head`. Git reads
 * them itself, so its filters, links, and modes count as in a commit. It works on a copy of the
 * index and writes objects beside it, so the checkout's own index and object store stay untouched.
 * Null when Git cannot record a path, such as a folder standing where the move has a file.
 */
async function fileChanges(root: string, head: string, paths: readonly string[]) {
  const [index, objects] = (
    await localBaseGit(root, ["rev-parse", "--git-path", "index", "--git-path", "objects"])
  )
    .split("\n")
    .map((path) => resolve(root, path));
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-base-content-"));
  try {
    const copy = resolve(directory, "index");
    const written = resolve(directory, "objects");
    // Git rereads a file as young as its index, so the copy keeps the index's time.
    const { atime, mtime } = await stat(index!);
    await copyFile(index!, copy);
    await utimes(copy, atime, mtime);
    await mkdir(written);
    const env = {
      GIT_INDEX_FILE: copy,
      GIT_OBJECT_DIRECTORY: written,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects!,
    };
    try {
      await localBaseGit(
        root,
        ["update-index", "-z", "--add", "--remove", "--ignore-skip-worktree-entries", "--stdin"],
        { env, input: paths.map((path) => `${path}\0`).join("") },
      );
    } catch (error) {
      // An exit code is Git's answer about a path; without one Git was stopped and said nothing.
      if (error instanceof LocalBaseGitError && error.exitCode !== null) return null;
      throw error;
    }
    return await indexChanges(root, head, env);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Whether two paths name one file on a disk that ignores case, where one move writes both. */
function sharesOneFile(changes: readonly Change[]): boolean {
  const names = new Set(changes.map(({ path }) => path.normalize("NFC").toLowerCase()));
  return names.size !== changes.length;
}

/** One path a move changes, with what its file and its index entry hold where they left `head`. */
export interface ComparedChange {
  change: Change;
  file: Entry | undefined;
  staged: Entry | undefined;
}

/** Every path from `head` to `target` beside its file, or null when Git cannot tell. */
export async function comparedChanges(
  root: string,
  head: string,
  target: string,
): Promise<ComparedChange[] | null> {
  const changes = rawChanges(
    await localBaseGit(root, [
      "diff-tree",
      "-r",
      "--raw",
      "-z",
      "--no-renames",
      "--no-abbrev",
      head,
      target,
    ]),
  );
  if (sharesOneFile(changes)) return null;
  const files = await fileChanges(
    root,
    head,
    changes.map(({ path }) => path),
  );
  if (files === null) return null;
  const staged = await indexChanges(root, head);
  return changes.map((change) => ({
    change,
    file: files.get(change.path)?.after,
    staged: staged.get(change.path)?.after,
  }));
}

/** Whether the file holds something that neither side of the move has. A missing file holds none. */
export const holdsOther = ({ change, file }: ComparedChange) =>
  file !== undefined && file.mode !== ABSENT_MODE && !sameEntry(file, change.after);

/**
 * The changes from `head` to `target` whose file already holds the target's content while the index
 * still holds `head`'s. Null when any path the move changes holds something else, in the file or
 * staged, because then the move has to wait. A file that is only missing does not: `reset --keep`
 * writes it, as it does without this comparison. An unresolved conflict stays Git's to refuse.
 */
async function sameContentChanges(
  root: string,
  head: string,
  target: string,
): Promise<Change[] | null> {
  const compared = await comparedChanges(root, head, target);
  if (compared === null) return null;
  const unstaged: Change[] = [];
  for (const path of compared) {
    const { change, file, staged } = path;
    if (file === undefined && staged === undefined) continue;
    if (staged !== undefined) {
      if (!sameEntry(file ?? change.before, change.after) || !sameEntry(staged, change.after))
        return null;
    } else if (holdsOther(path)) return null;
    else if (file !== undefined && sameEntry(file, change.after)) unstaged.push(change);
  }
  return unstaged;
}

const setIndexEntries = (root: string, changes: readonly Change[], side: "before" | "after") =>
  localBaseGit(root, ["update-index", "-z", "--index-info"], {
    input: changes
      .map((change) => `${change[side].mode} ${change[side].object}\t${change.path}\0`)
      .join(""),
  });

/**
 * Runs `move` again after it refused, once the index entries of the files that already hold the
 * target's content say so. A file edited meanwhile keeps its bytes: Git writes nothing at a path
 * whose entry is already the target's. When `move` refuses again, or fails, the entries go back.
 */
export async function moveOverSameContent(
  root: string,
  head: string,
  target: string,
  move: () => Promise<boolean>,
): Promise<boolean> {
  const changes = await sameContentChanges(root, head, target);
  if (changes === null || changes.length === 0) return false;
  // A commit that landed during the comparison is not part of `target`, and moving would drop it.
  if ((await localBaseGit(root, ["rev-parse", "HEAD"])).trim() !== head) return false;
  await setIndexEntries(root, changes, "after");
  let moved = false;
  try {
    moved = await move();
  } finally {
    if (!moved) await setIndexEntries(root, changes, "before");
  }
  return moved;
}
