import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { stopPastDeadline, WorkDeadlineExceededError } from "@lervo/repository-knowledge";

const run = promisify(execFile);
const MAXIMUM_TIPS = 16;

/**
 * Runs one Git command in `root`. Past `deadlineAt` (`performance.now()`), it starts none and throws
 * `WorkDeadlineExceededError`, so every Git step of a bounded turn end checks the bound first.
 */
export async function turnGit(
  root: string,
  args: string[],
  deadlineAt: number | undefined,
): Promise<string> {
  stopPastDeadline(deadlineAt);
  return (await run("git", ["-C", root, ...args], { maxBuffer: 32 * 1024 * 1024 })).stdout;
}

const nulList = (output: string) => output.split("\0").filter((path) => path !== "");

// Reflog entries that record a commit this checkout created, as opposed to moving to one: a
// fast-forward and a rebase's start or finish only move HEAD to an existing commit.
const CREATING_ENTRY = /^(?:commit|merge|rebase|cherry-pick|pull)/u;
const MOVING_ENTRY = /Fast-forward|\((?:start|finish)\)/u;

/**
 * The commits this checkout created since the turn began, from HEAD's reflog, which keeps the
 * host's own time of each step, even when a rebase keeps author dates as commit dates. Null means
 * the reflog cannot be read, and the commit dates of unpublished commits decide alone.
 */
export async function reflogCreated(
  root: string,
  started: number,
  deadlineAt?: number,
): Promise<Set<string> | null> {
  try {
    const created = new Set<string>();
    const entries = await turnGit(
      root,
      ["reflog", "show", "--date=unix", "--format=%H%x00%gd%x00%gs", "HEAD"],
      deadlineAt,
    );
    for (const line of entries.split("\n")) {
      const [hash, selector, subject] = line.split("\0");
      const time = Number(/@\{(\d+)\}$/u.exec(selector ?? "")?.[1]);
      const creates = CREATING_ENTRY.test(subject ?? "") && !MOVING_ENTRY.test(subject ?? "");
      if (hash && Number.isFinite(time) && time >= started && creates) created.add(hash);
    }
    return created;
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return null;
  }
}

/**
 * The commits that already existed when the turn began and that the checkout now builds on: the
 * prepared head, the checked-out commit when the turn made none, and every older parent of a
 * commit the turn made, such as the branch it switched to or the base it merged.
 */
async function preTurnTips(
  root: string,
  preparedHead: string,
  turnStartedAt: Date,
  deadlineAt: number | undefined,
): Promise<string[]> {
  const started = Math.floor(turnStartedAt.getTime() / 1000);
  const listing = await turnGit(
    root,
    ["rev-list", "--format=%H %ct %P", "--no-commit-header", "HEAD", "--not", preparedHead],
    deadlineAt,
  );
  const created = await reflogCreated(root, started, deadlineAt);
  // Commits no remote holds yet. Another agent's work merged to main during the turn is on
  // `origin/main`; a branch made elsewhere during the turn, such as a subagent's, is not.
  const unpublished = new Set(
    (await turnGit(root, ["rev-list", "HEAD", "--not", preparedHead, "--remotes"], deadlineAt))
      .split("\n")
      .filter((hash) => hash !== ""),
  );
  const commits = listing
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [hash, time, ...parents] = line.split(" ");
      // A commit is the turn's when this checkout's reflog created it, or when it is dated after
      // the turn began and no remote holds it yet (pli_a833ba95). A late date alone is not enough:
      // other agents' work merged to main during the turn carries one too, and binding it made
      // the declaration list files the turn never wrote. Unpublished late work made elsewhere,
      // such as a subagent's branch the turn merged, stays bound: binding too little is not safe.
      const late = Number(time) >= started && unpublished.has(hash!);
      const made = created?.has(hash!) === true || late;
      return { hash: hash!, made, parents };
    });
  const tips = new Set([preparedHead]);
  const head = (await turnGit(root, ["rev-parse", "HEAD"], deadlineAt)).trim();
  const madeHere = new Set(commits.filter((commit) => commit.made).map((commit) => commit.hash));
  if (!madeHere.has(head)) tips.add(head);
  for (const commit of commits)
    if (commit.made)
      for (const parent of commit.parents) if (!madeHere.has(parent)) tips.add(parent);
  return [...tips].slice(0, MAXIMUM_TIPS);
}

/**
 * The checkout's files as this turn changed them. A path whose bytes match a commit that existed
 * before the turn, such as one brought in by switching to another branch or merging its base, was
 * not written by this turn, so it keeps its prepared hash; only what differs from every such commit
 * is the turn's own change. A repository whose history cannot be read binds every change, as before.
 *
 * Known limit: a file the turn restores on purpose to the bytes of such a commit, as with
 * `git checkout main -- <path>`, reads as unchanged and is not bound.
 *
 * Past `deadlineAt` (`performance.now()`), it runs no further Git command and throws
 * `WorkDeadlineExceededError`; a deadline is never read as unreadable history.
 */
export async function turnAuthoredFiles(input: {
  root: string;
  /** The commit the checkout was on when the turn was prepared; null outside Git. */
  preparedHead: string | null;
  turnStartedAt: Date;
  beforeFiles: Readonly<Record<string, string>>;
  afterFiles: Readonly<Record<string, string>>;
  deadlineAt?: number;
}): Promise<Record<string, string>> {
  const changed = [
    ...new Set([...Object.keys(input.beforeFiles), ...Object.keys(input.afterFiles)]),
  ].filter((path) => input.beforeFiles[path] !== input.afterFiles[path]);
  if (changed.length === 0 || input.preparedHead === null) return { ...input.afterFiles };
  const preparedHead = input.preparedHead;
  let authored: Set<string>;
  try {
    const untracked = nulList(
      await turnGit(
        input.root,
        ["ls-files", "-z", "--others", "--exclude-standard"],
        input.deadlineAt,
      ),
    );
    authored = new Set(changed);
    const tips = await preTurnTips(input.root, preparedHead, input.turnStartedAt, input.deadlineAt);
    for (const tip of tips) {
      const differs = new Set([
        ...nulList(
          await turnGit(
            input.root,
            ["diff", "-z", "--name-only", "--no-renames", tip, "--"],
            input.deadlineAt,
          ),
        ),
        ...untracked,
      ]);
      for (const path of authored) if (!differs.has(path)) authored.delete(path);
    }
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return { ...input.afterFiles };
  }
  const files = { ...input.afterFiles };
  for (const path of changed) {
    if (authored.has(path)) continue;
    const before = input.beforeFiles[path];
    if (before === undefined) delete files[path];
    else files[path] = before;
  }
  return files;
}
