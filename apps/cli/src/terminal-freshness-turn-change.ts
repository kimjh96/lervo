// What a turn changed, for the freshness check at its end: the checkouts it worked in, and in each
// the paths it wrote and the commits it made. It reads Git and files and records nothing.
import { lstat, readFile, readlink } from "node:fs/promises";
import { resolve } from "node:path";

import {
  sha256,
  stopPastDeadline,
  WorkDeadlineExceededError,
  type DocumentFreshnessTurnChange,
} from "@lervo/repository-knowledge";

import {
  readPreparedRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./terminal-prepared-snapshot.js";
import {
  commitStarts,
  createdIn,
  headSteps,
  turnAuthoredFiles,
  untrackedPaths,
} from "./terminal-turn-authored-files.js";
import {
  preparedCheckout,
  preparingCheckout,
  TurnStartUnknownError,
  unpreparedCheckout,
} from "./terminal-turn-checkouts.js";
import { turnGit } from "./terminal-turn-git.js";
import { reachedCheckouts } from "./terminal-turn-reached-checkouts.js";

const nulList = (output: string) => output.split("\0").filter((path) => path !== "");

/** The hash a repository snapshot records for one path, or null when the path is gone. */
async function currentHash(root: string, path: string): Promise<string | null> {
  try {
    const stats = await lstat(resolve(root, path));
    if (stats.isSymbolicLink()) return sha256(`symlink\0${await readlink(resolve(root, path))}`);
    if (!stats.isFile()) return sha256("unsupported-entry");
    return sha256(await readFile(resolve(root, path)));
  } catch {
    return null;
  }
}

/**
 * Whether `git rev-parse --verify --quiet HEAD` failed because there is no commit: Git exits 1 on a
 * branch without one, and a snapshot without a commit was taken outside Git. Any other failure
 * leaves the turn's change unknown.
 */
function holdsNoCommit(
  error: unknown,
  prepared: Pick<PreparedRepositorySnapshot, "commits"> | null,
): boolean {
  if (error instanceof WorkDeadlineExceededError) return false;
  if ((error as { code?: unknown }).code === 1) return true;
  return prepared !== null && Object.keys(prepared.commits ?? {}).length === 0;
}

/**
 * The commits the turn created since it started and the paths it wrote, by the rule declarations
 * use (`turnAuthoredFiles`): a path is the turn's only when its bytes differ from the prepared
 * snapshot, so changes an earlier turn or another session left uncommitted are not this turn's,
 * and a merge of other work adds none. The base is the parent of the turn's oldest commit, or HEAD
 * when it made none. `prepared` is null for a checkout the turn moved to, whose start Git tells
 * (`unpreparedCheckout`). Past `deadlineAt` (`performance.now()`), it runs no further Git command or read
 * and throws `WorkDeadlineExceededError`.
 */
export async function freshnessTurnChange(
  executionRoot: string,
  turnStartedAt: Date,
  prepared: Pick<PreparedRepositorySnapshot, "files" | "commits"> | null,
  deadlineAt?: number,
): Promise<DocumentFreshnessTurnChange | null> {
  const git = (args: string[]) => turnGit(executionRoot, args, deadlineAt);
  const head = (
    await git(["rev-parse", "--verify", "--quiet", "HEAD"]).catch((error: unknown) => {
      if (holdsNoCommit(error, prepared)) return "";
      throw error;
    })
  ).trim();
  if (head === "") return null;
  const steps = await headSteps(executionRoot, deadlineAt);
  const created = createdIn(steps ?? [], Math.floor(turnStartedAt.getTime() / 1000));
  const createdHashes = new Set(created.map((commit) => commit.hash));
  // Oldest first, so the base is the first created commit's parent.
  const commits = (await git(["rev-list", "--reverse", "--parents", head, "-n", "512"]))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
    .filter(([commit]) => createdHashes.has(commit!));
  const candidates = new Set<string>();
  for (const [commit, ...parents] of commits) {
    if (parents.length !== 1) continue;
    for (const path of nulList(
      await git(["diff", "-z", "--name-only", "--no-renames", parents[0]!, commit!]),
    ))
      candidates.add(path);
  }
  for (const path of nulList(await git(["diff", "-z", "--name-only", "--no-renames", "HEAD"])))
    candidates.add(path);
  const untracked = await untrackedPaths(executionRoot, deadlineAt);
  for (const path of untracked) candidates.add(path);
  const current: Record<string, string> = {};
  for (const path of candidates) {
    stopPastDeadline(deadlineAt);
    const hash = await currentHash(executionRoot, path);
    if (hash !== null) current[path] = hash;
  }
  const before =
    prepared === null
      ? await unpreparedCheckout({
          root: executionRoot,
          turnStartedAt,
          candidates: [...candidates],
          current,
          deadlineAt,
        })
      : preparedCheckout(prepared);
  const afterFiles: Record<string, string> = { ...before.files, ...current };
  for (const path of candidates) if (current[path] === undefined) delete afterFiles[path];
  const turnFiles = await turnAuthoredFiles({
    root: executionRoot,
    preparedHead: before.head,
    turnStartedAt,
    beforeFiles: before.files,
    afterFiles,
    live: { head, steps, untracked },
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
  });
  const authored = [...candidates].filter((path) => turnFiles[path] !== before.files[path]);
  return {
    baseRevision: commits[0]?.[1] ?? head,
    headRevision: head,
    authoredPaths: authored.sort(),
    createdCommits: commits.map(([commit]) => commit!),
    commitStarts: commitStarts(created),
  };
}

/**
 * One checkout the turn worked in: the one it ended in, the one it began in when that is another,
 * or one its calls only reached. The snapshot is null where the turn's prompt prepared none.
 * `unread` stands for the checkouts it may have reached when the notes of them cannot be read, at
 * the root the turn ended in.
 */
export type TurnCheckout =
  | { role: "ended" | "began"; root: string; prepared: PreparedRepositorySnapshot | null }
  | { role: "unread"; root: string; prepared: null }
  | {
      role: "reached";
      root: string;
      prepared: null;
      /** When the turn first got there; what changed before is not the turn's. */
      since: Date;
      /** The paths its editing tools named there, the only ones known to be the turn's. */
      written: ReadonlySet<string>;
    };

/**
 * The checkouts whose changes are the turn's: the one it ends in and, when that one holds no
 * snapshot of the turn, the one it began in too. Null when no checkout holds the snapshot: without
 * the prepared bytes the turn's own paths cannot be told from earlier ones.
 */
async function turnCheckouts(
  executionRoot: string,
  observationId: string,
  deadlineAt: number | undefined,
): Promise<TurnCheckout[] | null> {
  const here = await readPreparedRepositorySnapshot(executionRoot, observationId).catch(() => null);
  if (here !== null) return [{ role: "ended", root: executionRoot, prepared: here }];
  const began = await preparingCheckout(executionRoot, observationId, deadlineAt);
  if (began === null) return null;
  // The checkout it began in first: it is often unchanged, which leaves its time to the other.
  return [
    { role: "began", ...began },
    { role: "ended", root: executionRoot, prepared: null },
  ];
}

/**
 * Why a turn's change cannot be told: no known start, a Git that failed, no time left, or a
 * checkout the turn reached that holds a change none of its editing tools named, which another
 * session working there may have made.
 */
export type UntoldChange =
  "store_unavailable" | "turn_change_unavailable" | "deadline_exceeded" | "turn_authorship_unknown";

/** The turn's change in one checkout, null when it changed nothing, or why it cannot be told. */
export async function changeIn(
  checkout: TurnCheckout,
  turnStartedAt: Date,
  deadlineAt: number | undefined,
): Promise<DocumentFreshnessTurnChange | null | UntoldChange> {
  if (checkout.role === "unread") return "store_unavailable";
  try {
    const { root, prepared } = checkout;
    const reached = checkout.role === "reached" ? checkout : null;
    const change = await freshnessTurnChange(
      root,
      reached?.since ?? turnStartedAt,
      prepared,
      deadlineAt,
    );
    if (
      change === null ||
      (change.authoredPaths.length === 0 && change.createdCommits.length === 0)
    )
      return null;
    const own =
      reached === null ||
      (change.authoredPaths.length > 0 &&
        change.authoredPaths.every((path) => reached.written.has(path)));
    return own ? change : "turn_authorship_unknown";
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) return "deadline_exceeded";
    return error instanceof TurnStartUnknownError ? "store_unavailable" : "turn_change_unavailable";
  }
}

/**
 * Finds the checkouts the turn began and ended in; a deadline, or a Git that cannot list them,
 * comes back as its reason.
 */
export async function foundCheckouts(
  executionRoot: string,
  observationId: string,
  deadlineAt: number | undefined,
): Promise<TurnCheckout[] | UntoldChange> {
  try {
    return (await turnCheckouts(executionRoot, observationId, deadlineAt)) ?? "store_unavailable";
  } catch (error) {
    return error instanceof WorkDeadlineExceededError
      ? "deadline_exceeded"
      : "turn_change_unavailable";
  }
}

/** The turn a Stop or a declaration asks about, as its hooks know it. */
export interface WorkedTurn {
  /** The checkout the turn is in now. */
  executionRoot: string;
  evidenceRoot: string;
  /** The session as terminal events keep it (`terminalProviderSessionDigest`). */
  terminalSessionDigest: string;
  observationId: string;
  turnStartedAt: Date;
}

/**
 * Every checkout the turn worked in: those it began and ended in, then the others its calls
 * reached (`terminal-turn-reached-checkouts.ts`).
 */
export async function workedCheckouts(
  turn: WorkedTurn,
  deadlineAt: number | undefined,
): Promise<TurnCheckout[] | UntoldChange> {
  const found = await foundCheckouts(turn.executionRoot, turn.observationId, deadlineAt);
  if (typeof found === "string") return found;
  const reached = await reachedCheckouts({
    evidenceRoot: turn.evidenceRoot,
    providerSessionDigest: turn.terminalSessionDigest,
    turnStartedAt: turn.turnStartedAt,
    except: found.map(({ root }) => root),
  }).catch(() => null);
  if (reached === null)
    return [...found, { role: "unread", root: turn.executionRoot, prepared: null }];
  return [
    ...found,
    ...reached.map((checkout) => ({ role: "reached" as const, prepared: null, ...checkout })),
  ];
}
