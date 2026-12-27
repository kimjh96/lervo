import { gitMergeHeadsFromFiles } from "@lervo/orchestrator";
import {
  WorkDeadlineExceededError,
  type DocumentFreshnessTurnChange,
} from "@lervo/repository-knowledge";

import { pathsDifferingFromCommit } from "./terminal-commit-file-hashes.js";
import { refSteps, turnGit, type RefStep } from "./terminal-turn-git.js";
import { unsharedCommits, type TakenCommit } from "./terminal-turn-shared-commits.js";

const MAXIMUM_TIPS = 16;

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
  /**
   * The branch HEAD left at its first checkout after the commit, null when it was detached; absent
   * when no checkout followed, so HEAD is still where the commit was made.
   */
  leftBranch?: string | null;
}

const createsCommit = (subject: string) => CREATING_ENTRY.test(subject) && !movesHead(subject);
// A checkout or a rebase's start puts HEAD on work without taking it into the turn's own branch.
const VISITING_ENTRY = /^(?:checkout:|rebase[^:]*\(start\):)/u;

/**
 * HEAD's steps in this checkout, newest first. The reflog keeps the host's own time of each step,
 * even when a rebase keeps author dates as commit dates. Null means it cannot be read.
 */
export async function headSteps(
  root: string,
  deadlineAt: number | undefined,
): Promise<RefStep[] | null> {
  try {
    return await refSteps(root, "HEAD", deadlineAt);
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    return null;
  }
}

/** Git names what a checkout left: the branch, or the commit of a detached HEAD. */
const LEAVING_ENTRY = /^checkout: moving from (\S+) to /u;
const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** The commits `steps` say this checkout created between two of the reflog's whole seconds. */
export function createdIn(
  steps: readonly RefStep[],
  started: number,
  ended = Number.POSITIVE_INFINITY,
): CreatedCommit[] {
  let leftBranch: string | null | undefined;
  return steps.flatMap(({ hash, time, subject }, index) => {
    const left = LEAVING_ENTRY.exec(subject)?.[1];
    if (left !== undefined) leftBranch = COMMIT_NAME.test(left) ? null : left;
    if (!hash || !Number.isFinite(time) || time < started || time > ended) return [];
    if (!createsCommit(subject)) return [];
    // Newest first, so the next entry is where HEAD was before this one.
    const previous = steps[index + 1]?.hash || null;
    return [{ hash, previous, subject, ...(leftBranch === undefined ? {} : { leftBranch }) }];
  });
}

/** The commits the checkout was brought to since the turn began. */
const takenIn = (steps: readonly RefStep[], started: number): TakenCommit[] =>
  steps.filter(
    ({ hash, time, subject }) => hash !== "" && time >= started && !VISITING_ENTRY.test(subject),
  );

/**
 * The turn's created commits from HEAD's reflog. Null means the reflog cannot be read, and the
 * commit dates of unpublished commits decide alone.
 */
export async function createdCommits(
  root: string,
  started: number,
  deadlineAt: number | undefined,
  ended = Number.POSITIVE_INFINITY,
): Promise<CreatedCommit[] | null> {
  const steps = await headSteps(root, deadlineAt);
  return steps && createdIn(steps, started, ended);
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
  const steps = (await refSteps(root, "HEAD", deadlineAt)).filter(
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
 * The paths the turn's commits wrote: those it created and those it took from elsewhere. They stay
 * the turn's after those commits are merged elsewhere and pulled back, when HEAD is a shared commit
 * that already holds their bytes. A commit wrote what differs from where HEAD was before it, so an
 * amended older commit gives only the amendment; a merge wrote only what differs from every parent,
 * such as a resolved conflict.
 */
async function committedPaths(
  root: string,
  created: readonly CreatedCommit[],
  taken: readonly string[],
  deadlineAt: number | undefined,
): Promise<string[]> {
  const written = created
    .filter((commit) => !REPLAYING_ENTRY.test(commit.subject))
    .map(({ hash, previous, subject }) =>
      previous === null || MERGING_ENTRY.test(subject) ? hash : `${hash} ${previous}`,
    );
  const steps = [...written, ...taken];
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

/** What the checkout builds on, told apart by whose it is. */
interface TurnHistory {
  /** The commits that are not the turn's and that its work, or the checkout itself, stands on. */
  tips: string[];
  /** The turn's commits that were made elsewhere, such as on a subagent's branch it merged. */
  taken: string[];
}

/**
 * Reads whose work the checkout builds on. The tips are the prepared head, the checked-out commit
 * when it is not the turn's, and every parent of a commit of the turn that is not, such as the
 * branch it switched to or the base it merged. A merge that still waits for its commit, as while its
 * conflicts are resolved, has already written the files of the commits it brings in, but only
 * `MERGE_HEAD` names them, so they are read as its parents would be.
 */
async function turnHistory(
  root: string,
  preparedHead: string,
  started: number,
  steps: readonly RefStep[],
  deadlineAt: number | undefined,
  end: TurnEnd | undefined,
  liveHead: string | undefined,
): Promise<TurnHistory> {
  const ended = endSecond(end);
  const created = new Set(createdIn(steps, started, ended).map(({ hash }) => hash));
  const head =
    end?.head ?? liveHead ?? (await turnGit(root, ["rev-parse", "HEAD"], deadlineAt)).trim();
  const merging = end?.mergeHeads ?? (await gitMergeHeadsFromFiles(root)) ?? [];
  const heads = [head, ...merging];
  const listing = await turnGit(
    root,
    ["rev-list", "--format=%H %ct %P", "--no-commit-header", ...heads, "--not", preparedHead],
    deadlineAt,
  );
  const commits = listing
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [hash = "", time, ...parents] = line.split(" ");
      const own = created.has(hash);
      return { hash, own, late: !own && Number(time) >= started, parents };
    });
  // A commit is the turn's when this checkout's reflog created it, or when it is dated after the
  // turn began and nothing shared holds it (pli_a833ba95). A late date alone is not enough: other
  // agents' work merged to main during the turn carries one too, and binding it made the
  // declaration list files the turn never wrote. Unshared late work made elsewhere, such as a
  // subagent's branch the turn merged, stays bound: binding too little is not safe.
  const unshared = commits.some((commit) => commit.late)
    ? await unsharedCommits({
        root,
        heads,
        preparedHead,
        taken: takenIn(steps, started),
        started,
        ended,
        deadlineAt,
      })
    : new Set<string>();
  const taken = commits
    .filter(({ hash, late }) => late && unshared.has(hash))
    .map(({ hash }) => hash);
  const madeHere = new Set([...commits.filter(({ own }) => own).map(({ hash }) => hash), ...taken]);
  const tips = new Set([preparedHead]);
  for (const tip of heads) if (!madeHere.has(tip)) tips.add(tip);
  for (const commit of commits)
    if (madeHere.has(commit.hash))
      for (const parent of commit.parents) if (!madeHere.has(parent)) tips.add(parent);
  return { tips: [...tips].slice(0, MAXIMUM_TIPS), taken };
}

/** The untracked paths of the checkout that Git does not ignore. */
export async function untrackedPaths(
  root: string,
  deadlineAt: number | undefined,
): Promise<string[]> {
  return nulList(
    await turnGit(root, ["ls-files", "-z", "--others", "--exclude-standard"], deadlineAt),
  );
}

/** What a caller already asked Git about the live checkout, so the same turn end asks it once. */
export interface LiveCheckout {
  head: string;
  /** HEAD's steps (`headSteps`); null when they cannot be read. */
  steps: readonly RefStep[] | null;
  /** The untracked paths Git does not ignore. */
  untracked: readonly string[];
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
 * `live` holds what the caller already read of the checkout; what it leaves out is read here.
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
  live?: LiveCheckout;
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
        ? (input.live?.untracked ?? (await untrackedPaths(input.root, input.deadlineAt)))
        : [];
    authored = new Set(changed);
    const started = Math.floor(input.turnStartedAt.getTime() / 1000);
    const steps =
      (input.live === undefined
        ? await headSteps(input.root, input.deadlineAt)
        : input.live.steps) ?? [];
    const created = createdIn(steps, started, endSecond(end));
    const { tips, taken } = await turnHistory(
      input.root,
      preparedHead,
      started,
      steps,
      input.deadlineAt,
      end,
      input.live?.head,
    );
    const committed = new Set(await committedPaths(input.root, created, taken, input.deadlineAt));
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
