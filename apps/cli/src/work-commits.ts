// What Git says of a commit an agent names to `lervo work` (ADR-0700). The rules trust the commit
// they are given, so a made-up or repeated one must never reach them as something new.
import { runGit } from "./workspace-base-git.js";

/** The most entries of a worktree's own `HEAD` reflog one look reads, newest first. */
const REFLOG_ENTRIES = 500;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const COMMIT = /^[a-f0-9]{40,64}$/u;

/** The full ID of a commit of this repository, or null when nothing here has that name. */
export async function commitNamed(root: string, name: string): Promise<string | null> {
  if (!NAME.test(name)) return null;
  const found = await runGit(root, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).catch(
    () => "",
  );
  return COMMIT.test(found) ? found : null;
}

/** Of `commits`, each full commit ID this repository's Git can read. */
export async function commitsReadable(
  root: string,
  commits: readonly string[],
): Promise<ReadonlySet<string>> {
  const readable = new Set<string>();
  for (const commit of new Set(commits))
    if ((await commitNamed(root, commit)) === commit) readable.add(commit);
  return readable;
}

/** One state of one file: its path, and the content it had, or that it was absent. */
type FileState = string;
const state = (path: string, blob: string): FileState => `${path}\0${blob}`;
const ABSENT = /^0+$/u;

interface OwnCommit {
  readonly at: number;
  /** The states this commit brought that its files never had in this worktree before. */
  readonly brought: readonly FileState[];
}

interface LoggedCommit {
  readonly at: number;
  readonly subject: string;
  /** Who and when the change was first written; a rebase keeps it. */
  readonly written: string;
  readonly changes: readonly { path: string; before: string; after: string }[];
  /**
   * For a merge, the files whose merged content its author wrote: a resolved conflict, or a change
   * beyond both sides. Null for a commit with one parent, or an entry that never makes its own.
   */
  readonly resolved: ReadonlySet<string> | null;
}

const RECORD = "\x1e";
const MADE = /^commit(?: \((?:amend|initial)\))?:/u;
/** A merge its author committed here, as after resolving a conflict; Git's own merges say `merge`. */
const MERGED = /^commit \(merge\):/u;
const REBASED = /^rebase\b/u;
const ownable = (subject: string) => [MADE, MERGED, REBASED].some((kind) => kind.test(subject));
/**
 * One file a commit changes: a colon per parent, a mode and a content for each parent and for the
 * commit, then how it changed. A merge's line has more than one parent.
 */
function changeOf(line: string): { path: string; before: string; after: string } | null {
  const fields = /^(:+)([^\t]+)\t(.+)$/u.exec(line);
  if (fields === null) return null;
  const sides = fields[1]!.length + 1;
  const values = fields[2]!.split(" ");
  const blobs = values.slice(sides, sides * 2);
  if (values.length !== sides * 2 + 1 || !blobs.every((blob) => /^[a-f0-9]+$/u.test(blob)))
    return null;
  // A merge's file is read against its first side, the content this worktree had.
  return { path: fields[3]!, before: blobs[0]!, after: blobs.at(-1)! };
}

/**
 * The files of a merge whose content differs from each side in some part: what its author wrote.
 * A part Git merged itself matches one side, so a merge with no conflict and nothing added has none.
 */
async function resolvedBy(worktree: string, merge: string): Promise<Set<string>> {
  const combined = await runGit(worktree, ["diff-tree", "--cc", "--no-commit-id", "-r", merge]);
  return new Set([...combined.matchAll(/^diff --cc (.+)$/gmu)].map((found) => found[1]!));
}

/** The worktree's `HEAD` reflog, oldest first, with what each entry's commit changes. */
async function headHistory(worktree: string): Promise<LoggedCommit[]> {
  const log = await runGit(worktree, [
    "log",
    "--walk-reflogs",
    "--date=unix",
    "--raw",
    // A merge lists the files that differ from each of its sides.
    "-c",
    "--no-abbrev",
    "--no-renames",
    `--format=${RECORD}%gs%x00%gd%x00%ae %at %s%x00%H %P`,
    `-n${REFLOG_ENTRIES}`,
    "HEAD",
  ]);
  const entries = log
    .split(RECORD)
    .slice(1)
    .map(async (entry) => {
      const [first = "", ...raw] = entry.split("\n");
      const [subject = "", selector = "", written = "", ids = ""] = first.split("\0");
      const [commit = "", ...parents] = ids.split(" ");
      const changes = raw.flatMap((line) => changeOf(line) ?? []);
      const at = Number(/@\{(\d+)\}$/u.exec(selector)?.[1] ?? Number.NaN) * 1000;
      const ownMerge = parents.length > 1 && ownable(subject);
      const resolved = ownMerge ? await resolvedBy(worktree, commit) : null;
      return { at, subject, written, changes, resolved };
    });
  return (await Promise.all(entries)).reverse();
}

/**
 * The commits this worktree made itself, and the states each brought. A commit that came by a
 * merge, a pull, a checkout, or a cherry-pick was made elsewhere; a rebase makes its own again. A
 * merge committed here brings only what its author wrote in it, such as a resolved conflict. A
 * state its file had before brings nothing: an empty commit, a new message, a change taken back, or
 * one made again.
 */
async function ownCommits(worktree: string): Promise<OwnCommit[]> {
  const seen = new Set<FileState>();
  const written = new Set<string>();
  return (await headHistory(worktree)).flatMap((entry) => {
    const made = MADE.test(entry.subject);
    if (made) written.add(entry.written);
    const own =
      made ||
      MERGED.test(entry.subject) ||
      (REBASED.test(entry.subject) && written.has(entry.written));
    const brought: FileState[] = [];
    for (const { path, before, after } of entry.changes) {
      const mine = own && (entry.resolved?.has(path) ?? true);
      // What a file was before its own change is what taking the change back would return to.
      if (mine) seen.add(state(path, before));
      if (mine && !seen.has(state(path, after))) brought.push(state(path, after));
      seen.add(state(path, after));
    }
    return own ? [{ at: entry.at, brought }] : [];
  });
}

const ancestor = (root: string, older: string, newer: string) =>
  runGit(root, ["merge-base", "--is-ancestor", older, newer]).then(
    () => true,
    () => false,
  );

/** Every file of a commit and its content. */
async function filesOf(worktree: string, commit: string): Promise<Map<string, string>> {
  const listed = await runGit(worktree, ["ls-tree", "-r", commit]);
  return new Map(
    listed.split("\n").flatMap((line) => {
      const match = /^\d+ \S+ ([a-f0-9]+)\t(.+)$/u.exec(line);
      return match === null ? [] : [[match[2]!, match[1]!] as const];
    }),
  );
}

function holds(files: ReadonlyMap<string, string>, wanted: FileState): boolean {
  const [path = "", blob = ""] = wanted.split("\0");
  return ABSENT.test(blob) ? !files.has(path) : files.get(path) === blob;
}

/**
 * Whether a result holds something its worker committed itself since it took the work, and that no
 * earlier result holds. Another's commit, a change given before, and one taken back and made again
 * hold nothing of the kind. What Git cannot read is not new.
 */
export async function bringsNewWork(input: {
  readonly worktree: string;
  readonly commit: string;
  readonly earlier: readonly string[];
  readonly takenMs: number;
}): Promise<boolean> {
  try {
    const brought = (await ownCommits(input.worktree))
      // The reflog keeps whole seconds: a commit of that same second was made after.
      .filter(({ at }) => at + 999 >= input.takenMs)
      .flatMap((commit) => commit.brought);
    if (brought.length === 0) return false;
    for (const before of input.earlier)
      if (await ancestor(input.worktree, input.commit, before)) return false;
    const given = await filesOf(input.worktree, input.commit);
    const held = brought.filter((item) => holds(given, item));
    for (const commit of input.earlier) {
      if (held.length === 0) return false;
      const before = await filesOf(input.worktree, commit);
      for (let index = held.length - 1; index >= 0; index -= 1)
        if (holds(before, held[index]!)) held.splice(index, 1);
    }
    return held.length > 0;
  } catch {
    return false;
  }
}

/**
 * Whether this worktree committed something new itself since then. The reflog keeps whole seconds,
 * so a commit of that same second does not count: one commit must never be new twice.
 */
export async function committedSince(worktree: string, sinceMs: number): Promise<boolean> {
  const commits = await ownCommits(worktree).catch(() => []);
  return commits.some(({ at, brought }) => at > sinceMs && brought.length > 0);
}
