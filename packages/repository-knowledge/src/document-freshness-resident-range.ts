import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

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

export interface ResidentPaths {
  changed: string[];
  deleted: string[];
}

export interface ResidentChangedPaths extends ResidentPaths {
  /**
   * What an unchecked commit changed although `head` holds it as `base` did: it went back to an
   * earlier text. Only a document whose own text differs can no longer match it.
   */
  restored: ResidentPaths;
  /**
   * What differs through commits a turn end checked alone. Only a document an unchecked commit
   * put back can no longer match it.
   */
  checkedOnly: ResidentPaths;
}

/**
 * Every added, modified, and deleted path between two revisions, renames as delete and add. None
 * is left out: a range Git cannot list throws, and the check is recorded as unchecked.
 */
async function diffPaths(root: string, base: string, head: string): Promise<ResidentPaths> {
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

async function listCommits(root: string, range: string): Promise<string[]> {
  return (await residentGit(root, ["rev-list", range])).split("\n").filter(Boolean);
}

/** `paths` by whether `head` holds them. A path added and removed within a range is deleted. */
async function pathsAt(
  root: string,
  head: string,
  paths: readonly string[],
): Promise<ResidentPaths> {
  if (paths.length === 0) return { changed: [], deleted: [] };
  const held = new Set(
    (await residentGit(root, ["ls-tree", "-r", "--name-only", "-z", head])).split("\0"),
  );
  return {
    changed: paths.filter((path) => held.has(path)),
    deleted: paths.filter((path) => !held.has(path)),
  };
}

/**
 * The paths that differ between `base` and `head`, apart from those only commits a turn end
 * checked changed. Commits on either side count: a base that is no ancestor of HEAD left its own
 * changes behind. The commit Lervo assembled for the view sets a whole overlay again, so it puts
 * no path back; it names only what the overlay really changed.
 */
export async function residentChangedPaths(input: {
  root: string;
  base: string;
  head: string;
  checked: ReadonlySet<string>;
  assembledCommit: string | null;
}): Promise<ResidentChangedPaths> {
  const { root, base, head, checked, assembledCommit } = input;
  const net = await diffPaths(root, base, head);
  const unchecked = (commit: string) => !checked.has(commit);
  const commits = await listCommits(root, `${base}...${head}`);
  const touched = commits.every(unchecked)
    ? null
    : await touchedPaths(root, commits.filter(unchecked));
  const differs = new Set([...net.changed, ...net.deleted]);
  const edited = await touchedPaths(
    root,
    (await listCommits(root, `${base}..${head}`)).filter(
      (commit) => unchecked(commit) && commit !== assembledCommit,
    ),
  );
  const restored = await pathsAt(
    root,
    head,
    [...edited].filter((path) => !differs.has(path)),
  );
  const seen = (path: string) => touched?.has(path) ?? true;
  return {
    changed: net.changed.filter(seen),
    deleted: net.deleted.filter(seen),
    restored,
    checkedOnly: {
      changed: net.changed.filter((path) => !seen(path)),
      deleted: net.deleted.filter((path) => !seen(path)),
    },
  };
}
