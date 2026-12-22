import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { DocumentFreshnessUncheckedChange } from "./document-freshness-suspicion-store.js";

/**
 * ADR-0716 section 4, amended by ADR-0887: where a resident check starts and which paths its range
 * changed. A range is two trees, the start's and HEAD's, so the start needs no line of history to
 * HEAD: the knowledge store view's HEAD is a new commit on the checkout's HEAD at every move, and
 * no such commit descends from the one before.
 */
const execute = promisify(execFile);

/** Runs one Git command in `root`, with `input` on its standard input, and returns its output. */
export async function residentGit(root: string, args: string[], input?: string): Promise<string> {
  const running = execute("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    timeout: 60_000,
    windowsHide: true,
  });
  // A Git that ends before it read everything closes the pipe; its exit code says what failed.
  running.child.stdin?.on("error", () => undefined);
  running.child.stdin?.end(input ?? "");
  return (await running).stdout;
}

/** Which of `revisions` are commits this repository still holds. */
async function existingCommits(root: string, revisions: readonly string[]): Promise<Set<string>> {
  if (revisions.length === 0) return new Set();
  const lines = (
    await residentGit(
      root,
      ["cat-file", "--batch-check=%(objecttype)"],
      `${revisions.join("\n")}\n`,
    )
  ).split("\n");
  return new Set(revisions.filter((_, index) => lines[index] === "commit"));
}

/** Where the next resident check starts, and which earlier starts its range covers. */
export interface ResidentStart {
  /** The oldest start still unchecked, else the checked revision; null when Git holds neither. */
  base: string | null;
  /** The starts Git still holds. A success from `base` covers every one of them. */
  covered: ReadonlySet<string>;
}

/**
 * The oldest resident record that names a start Git still holds comes first: comparing its tree
 * with HEAD's covers every range that began later, the checked revision's included, so one check
 * closes every gap behind it.
 */
export async function residentStart(
  root: string,
  checkedRevision: string | null,
  unchecked: readonly DocumentFreshnessUncheckedChange[],
): Promise<ResidentStart> {
  const skipped = unchecked
    .filter((change) => change.enforcementPoint === "resident")
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt))
    .flatMap((change) => (change.baseRevision === undefined ? [] : [change.baseRevision]));
  const starts = [...skipped, ...(checkedRevision === null ? [] : [checkedRevision])];
  const covered = await existingCommits(root, starts);
  return { base: starts.find((start) => covered.has(start)) ?? null, covered };
}

export interface ResidentChangedPaths {
  changed: string[];
  deleted: string[];
}

/**
 * Every added, modified, and deleted path between two revisions, renames as delete and add. None
 * is left out: a range Git cannot list throws, and the check is recorded as unchecked.
 */
async function diffPaths(root: string, base: string, head: string): Promise<ResidentChangedPaths> {
  const records = (
    await residentGit(root, ["diff", "--name-status", "--no-renames", "-z", base, head])
  ).split("\0");
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let index = 0; index + 1 < records.length; index += 2) {
    const status = records[index]!;
    const path = records[index + 1]!;
    if (status === "" || path === "") continue;
    (status.startsWith("D") ? deleted : changed).push(path);
  }
  return { changed, deleted };
}

/** Every path the commits changed, each compared with its first parent, or with nothing. */
async function touchedPaths(root: string, commits: readonly string[]): Promise<Set<string>> {
  if (commits.length === 0) return new Set();
  const names = await residentGit(
    root,
    [
      ...["-c", "log.showRoot=true", "log", "--no-walk=unsorted", "--stdin", "--format="],
      ...["--name-only", "--no-renames", "--diff-merges=first-parent", "-z"],
    ],
    `${commits.join("\n")}\n`,
  );
  return new Set(names.split("\0").filter(Boolean));
}

/**
 * The paths that differ between `base` and `head`, without those only commits a turn end checked
 * changed. Commits on either side count: a base that is no ancestor of HEAD left its own changes
 * behind. A commit alone adds no path, so a commit that sets a whole overlay again, as the view's
 * does, names only what the overlay or the history really changed.
 */
export async function residentChangedPaths(
  root: string,
  base: string,
  head: string,
  checked: ReadonlySet<string>,
): Promise<ResidentChangedPaths> {
  const net = await diffPaths(root, base, head);
  const commits = (await residentGit(root, ["rev-list", `${base}...${head}`]))
    .split("\n")
    .filter(Boolean);
  const unchecked = commits.filter((commit) => !checked.has(commit));
  if (unchecked.length === commits.length) return net;
  const touched = await touchedPaths(root, unchecked);
  return {
    changed: net.changed.filter((path) => touched.has(path)),
    deleted: net.deleted.filter((path) => touched.has(path)),
  };
}
