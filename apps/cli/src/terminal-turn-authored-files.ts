import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { gitMergeHeadsFromFiles } from "@lervo/orchestrator";
import {
  stopPastDeadline,
  WorkDeadlineExceededError,
  type DocumentFreshnessTurnChange,
} from "@lervo/repository-knowledge";
import { baseBranchElsewhere } from "@lervo/repository-knowledge-runtime";

import { gitTimeLimit, pathsDifferingFromCommit } from "./terminal-commit-file-hashes.js";

const run = promisify(execFile);
const MAXIMUM_TIPS = 16;

/**
 * Runs one Git command in `root`. Past `deadlineAt` (`performance.now()`), it starts none, stops one
 * still running, and throws `WorkDeadlineExceededError`, so no Git step of a bounded turn end, a hung
 * one included, outlives the bound.
 */
export async function turnGit(
  root: string,
  args: string[],
  deadlineAt: number | undefined,
  stdin?: string,
): Promise<string> {
  stopPastDeadline(deadlineAt);
  const running = run("git", ["-C", root, ...args], {
    maxBuffer: 32 * 1024 * 1024,
    ...gitTimeLimit(deadlineAt),
  });
  if (stdin !== undefined) {
    // A Git that exits before reading its input fails the command itself, which `running` reports.
    running.child.stdin?.on("error", () => undefined);
    running.child.stdin?.end(stdin);
  }
  try {
    return (await running).stdout;
  } catch (error) {
    // Only the time limit kills it; Git's own failure carries its exit code instead.
    if ((error as { killed?: boolean }).killed === true)
      throw new WorkDeadlineExceededError({ cause: error });
    throw error;
  }
}

const nulList = (output: string) => output.split("\0").filter((path) => path !== "");

// Reflog entries that record a commit this checkout created, as opposed to moving to one.
const CREATING_ENTRY = /^(?:commit|merge|rebase|cherry-pick|revert|pull)/u;
// A rebase writes older commits again, so what its entries carry is not all the turn's own work.
const REPLAYING_ENTRY = /^(?:rebase|pull\b[^:]*\()/u;
const MERGING_ENTRY = /^(?:commit \(merge\)|merge|pull)/u;

/**
 * Whether an entry only moves HEAD to an existing commit: a rebase's start or finish, or a
 * fast-forward. Git writes `<action>: <detail>`, and the detail is the commit's own subject for a
 * commit and for a replayed step such as `rebase (pick)`, so no word in it is read there.
 */
function movesHead(entry: string): boolean {
  const end = entry.indexOf(": ");
  const action = end < 0 ? entry : entry.slice(0, end);
  if (/ \((?:start|finish)\)$/u.test(action)) return true;
  const carriesSubject = action.startsWith("commit") || action.endsWith(")");
  return !carriesSubject && /: fast-forward(?: \(no commit created|$)/iu.test(entry.slice(end));
}

/**
 * Where a turn that is judged after it ended had left the checkout. The live checkout may already
 * hold the next turn's commits and edits, so only this and the end's file hashes describe the turn.
 */
export interface TurnEnd {
  /** The commit the checkout was on when the turn ended; null when the end recorded none. */
  head: string | null;
  /** The commits a merge that still waited for its own commit was bringing in. */
  mergeHeads: readonly string[];
  at: Date;
}

/** The end of the turn in the reflog's whole seconds; a turn judged as it ends has no bound. */
const endSecond = (end: TurnEnd | undefined) =>
  end === undefined ? Number.POSITIVE_INFINITY : Math.floor(end.at.getTime() / 1000);

/** A commit this checkout created since the turn began, and the commit HEAD was on before it. */
export interface CreatedCommit {
  hash: string;
  previous: string | null;
  subject: string;
}

/** One step of HEAD in this checkout's reflog; the time is in the reflog's whole seconds. */
interface HeadStep {
  hash: string;
  time: number;
  subject: string;
}

/** HEAD's steps in this checkout, newest first. */
async function headSteps(root: string, deadlineAt: number | undefined): Promise<HeadStep[]> {
  const output = await turnGit(
    root,
    ["reflog", "show", "--date=unix", "--format=%H%x00%gd%x00%gs", "HEAD"],
    deadlineAt,
  );
  return output.split("\n").map((line) => {
    const [hash = "", selector = "", subject = ""] = line.split("\0");
    return { hash, time: Number(/@\{(\d+)\}$/u.exec(selector)?.[1]), subject };
  });
}

const createsCommit = (subject: string) => CREATING_ENTRY.test(subject) && !movesHead(subject);

/**
 * The turn's created commits from HEAD's reflog, which keeps the host's own time of each step, even
 * when a rebase keeps author dates as commit dates. Null means the reflog cannot be read, and the
 * commit dates of unpublished commits decide alone.
 */
export async function createdCommits(
  root: string,
  started: number,
  deadlineAt: number | undefined,
  ended = Number.POSITIVE_INFINITY,
): Promise<CreatedCommit[] | null> {
  try {
    const steps = await headSteps(root, deadlineAt);
    return steps.flatMap(({ hash, time, subject }, index) => {
      if (!hash || !Number.isFinite(time) || time < started || time > ended) return [];
      if (!createsCommit(subject)) return [];
      // Newest first, so the next entry is where HEAD was before this one.
      return [{ hash, previous: steps[index + 1]?.hash || null, subject }];
    });
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return null;
  }
}

/**
 * The commit this checkout was on when the turn began: HEAD's last step before it, or, for a
 * checkout made during the turn, the commit it was made at. Null when the reflog does not say.
 */
export async function headBeforeTurn(
  root: string,
  turnStartedAt: Date,
  deadlineAt: number | undefined,
): Promise<string | null> {
  const started = Math.floor(turnStartedAt.getTime() / 1000);
  const steps = (await headSteps(root, deadlineAt)).filter(
    ({ hash, time }) => hash !== "" && Number.isFinite(time),
  );
  const before = steps.find(({ time }) => time < started);
  if (before !== undefined) return before.hash;
  const first = steps.at(-1);
  return first === undefined || createsCommit(first.subject) ? null : first.hash;
}

const AMENDING_ENTRY = /^commit \(amend\)/u;

/**
 * Where HEAD was before each created commit. A commit the turn amended is held by the one that
 * replaced it, so its start leads there.
 */
export function commitStarts(
  created: readonly CreatedCommit[],
): DocumentFreshnessTurnChange["commitStarts"] {
  const heldBy = new Map<string, string>();
  const starts = [];
  // Newest first, so an amended commit's replacement is known before the commit itself.
  for (const { hash, previous, subject } of created) {
    if (previous === null) continue;
    const commit = heldBy.get(hash) ?? hash;
    if (AMENDING_ENTRY.test(subject)) heldBy.set(previous, commit);
    starts.push({ from: previous, commit });
  }
  return starts;
}

/**
 * The paths the turn's own commits wrote. They stay the turn's after those commits are merged
 * elsewhere and pulled back, when HEAD is a published commit that already holds their bytes. A
 * commit wrote what differs from where HEAD was before it, so an amended older commit gives only
 * the amendment; a merge wrote only what differs from every parent, such as a resolved conflict.
 */
async function committedPaths(
  root: string,
  created: readonly CreatedCommit[],
  deadlineAt: number | undefined,
): Promise<string[]> {
  const steps = created
    .filter((commit) => !REPLAYING_ENTRY.test(commit.subject))
    .map(({ hash, previous, subject }) =>
      previous === null || MERGING_ENTRY.test(subject) ? hash : `${hash} ${previous}`,
    );
  if (steps.length === 0) return [];
  return nulList(
    await turnGit(
      root,
      ["diff-tree", "--stdin", "-r", "-c", "-z", "--name-only", "--no-renames", "--no-commit-id"],
      deadlineAt,
      `${steps.join("\n")}\n`,
    ),
  );
}

/**
 * The commits of `heads` that nothing shared holds yet. A commit on a remote is shared, and so is
 * one on the local base branch while this checkout is on another branch: a team that lands its work
 * on a local `main` without pushing shares it there (pli_c670f2c3). On the base branch itself that
 * says nothing, because every commit made or merged here is on it at once.
 */
async function unsharedCommits(
  root: string,
  heads: readonly string[],
  preparedHead: string,
  deadlineAt: number | undefined,
): Promise<Set<string>> {
  const base = await baseBranchElsewhere(root, gitTimeLimit(deadlineAt));
  // A base known only from the remote has no local branch, and Git then skips the name.
  const shared = ["--remotes", ...(base === null ? [] : [`refs/heads/${base}`])];
  const listing = await turnGit(
    root,
    ["rev-list", "--ignore-missing", ...heads, "--not", preparedHead, ...shared],
    deadlineAt,
  );
  return new Set(listing.split("\n").filter((hash) => hash !== ""));
}

/**
 * The commits that already existed when the turn began and that the checkout now builds on: the
 * prepared head, the checked-out commit when the turn made none, and every older parent of a
 * commit the turn made, such as the branch it switched to or the base it merged. A merge that still
 * waits for its commit, as while its conflicts are resolved, has already written the files of the
 * commits it brings in, but only `MERGE_HEAD` names them, so they are read as its parents would be.
 */
async function preTurnTips(
  root: string,
  preparedHead: string,
  started: number,
  created: ReadonlySet<string> | null,
  deadlineAt: number | undefined,
  end: TurnEnd | undefined,
): Promise<string[]> {
  const head = end?.head ?? (await turnGit(root, ["rev-parse", "HEAD"], deadlineAt)).trim();
  const merging = end?.mergeHeads ?? (await gitMergeHeadsFromFiles(root)) ?? [];
  const heads = [head, ...merging];
  const listing = await turnGit(
    root,
    ["rev-list", "--format=%H %ct %P", "--no-commit-header", ...heads, "--not", preparedHead],
    deadlineAt,
  );
  const unshared = await unsharedCommits(root, heads, preparedHead, deadlineAt);
  const commits = listing
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [hash, time, ...parents] = line.split(" ");
      // A commit is the turn's when this checkout's reflog created it, or when it is dated after
      // the turn began and nothing shared holds it yet (pli_a833ba95). A late date alone is not
      // enough: other agents' work merged to main during the turn carries one too, and binding it
      // made the declaration list files the turn never wrote. Unshared late work made elsewhere,
      // such as a subagent's branch the turn merged, stays bound: binding too little is not safe.
      const late = Number(time) >= started && unshared.has(hash!);
      const made = created?.has(hash!) === true || late;
      return { hash: hash!, made, parents };
    });
  const tips = new Set([preparedHead]);
  const madeHere = new Set(commits.filter((commit) => commit.made).map((commit) => commit.hash));
  for (const tip of heads) if (!madeHere.has(tip)) tips.add(tip);
  for (const commit of commits)
    if (commit.made)
      for (const parent of commit.parents) if (!madeHere.has(parent)) tips.add(parent);
  return [...tips].slice(0, MAXIMUM_TIPS);
}

/** The live checkout's paths whose bytes differ from `tip`, with every untracked path. */
async function livePathsDifferingFrom(
  root: string,
  tip: string,
  untracked: readonly string[],
  deadlineAt: number | undefined,
): Promise<Set<string>> {
  const differing = await turnGit(
    root,
    ["diff", "-z", "--name-only", "--no-renames", tip, "--"],
    deadlineAt,
  );
  return new Set([...nulList(differing), ...untracked]);
}

/**
 * The checkout's files as this turn changed them. A path whose bytes match a commit that existed
 * before the turn, such as one brought in by switching to another branch or merging its base, was
 * not written by this turn, so it keeps its prepared hash; only what differs from every such commit
 * is the turn's own change. A path one of the turn's own commits wrote is the turn's wherever that
 * commit has since been merged. A repository whose history cannot be read binds every change, as before.
 *
 * Known limits: a file the turn restores on purpose to the bytes of such a commit, as with
 * `git checkout main -- <path>`, and does not commit reads as unchanged and is not bound. A conflict
 * the turn resolved while rebasing is not bound once the rebased commit was merged and pulled back.
 *
 * With `end`, the turn is judged as it ended, whatever the checkout holds now: commits made after it
 * are ignored, and `afterFiles`, not the live files, is compared with those commits.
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
  /** The turn's end, for a turn judged after it ended; absent for one judged as it ends. */
  end?: TurnEnd;
  deadlineAt?: number;
}): Promise<Record<string, string>> {
  const changed = [
    ...new Set([...Object.keys(input.beforeFiles), ...Object.keys(input.afterFiles)]),
  ].filter((path) => input.beforeFiles[path] !== input.afterFiles[path]);
  const { end } = input;
  if (changed.length === 0 || input.preparedHead === null || end?.head === null)
    return { ...input.afterFiles };
  const preparedHead = input.preparedHead;
  let authored: Set<string>;
  try {
    const untracked =
      end === undefined
        ? nulList(
            await turnGit(
              input.root,
              ["ls-files", "-z", "--others", "--exclude-standard"],
              input.deadlineAt,
            ),
          )
        : [];
    authored = new Set(changed);
    const started = Math.floor(input.turnStartedAt.getTime() / 1000);
    const created = await createdCommits(input.root, started, input.deadlineAt, endSecond(end));
    const committed = new Set(await committedPaths(input.root, created ?? [], input.deadlineAt));
    const tips = await preTurnTips(
      input.root,
      preparedHead,
      started,
      created && new Set(created.map((commit) => commit.hash)),
      input.deadlineAt,
      end,
    );
    for (const tip of tips) {
      const differs =
        end === undefined
          ? await livePathsDifferingFrom(input.root, tip, untracked, input.deadlineAt)
          : await pathsDifferingFromCommit({
              root: input.root,
              commit: tip,
              paths: [...authored].filter((path) => !committed.has(path)),
              files: input.afterFiles,
              deadlineAt: input.deadlineAt,
            });
      for (const path of authored)
        if (!differs.has(path) && !committed.has(path)) authored.delete(path);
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
