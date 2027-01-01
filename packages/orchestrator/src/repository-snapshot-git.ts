import { createHash } from "node:crypto";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { gitFoundNoRepository, runSnapshotGit } from "./repository-snapshot-git-run.js";
import { RepositorySnapshotError } from "./repository-snapshot-policy.js";

/**
 * Git's own entry at the top of a checkout: a folder, or in a linked worktree a file that names one.
 * No revision holds it, so equal files have equal revisions in a repository and its worktrees.
 */
export const GIT_ENTRY = ".git";

/** A Git child process timeout: its own limit, cut to what remains of the snapshot deadline. */
export function gitTimeout(maximumMs: number, deadlineMs?: number): number {
  return Math.max(1, Math.min(maximumMs, Math.ceil((deadlineMs ?? Infinity) - performance.now())));
}

const COMMIT = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/u;
const REF = /^refs\/[A-Za-z0-9._/-]+$/u;
/** Variables that make Git resolve another repository or ref than its files at `root`. */
const REPOSITORY_OVERRIDES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_NAMESPACE"];

const isAbsent = (error: unknown) => (error as { code?: unknown } | null)?.code === "ENOENT";

/** A small file's text: undefined when there is no such file, null when it is there but unread. */
async function readSmall(path: string): Promise<string | undefined | null> {
  try {
    const content = await readFile(path, "utf8");
    return content.length <= 64 * 1024 ? content : null;
  } catch (error) {
    return isAbsent(error) ? undefined : null;
  }
}

interface CheckoutHead {
  head: string;
  gitDirectory: string;
  commonDirectory: string;
}

/** The checkout's HEAD file, or undefined when Git must answer, as for a reftable store. */
async function headFromFiles(root: string): Promise<CheckoutHead | undefined> {
  if (REPOSITORY_OVERRIDES.some((name) => process.env[name] !== undefined)) return undefined;
  const dotGit = resolve(root, ".git");
  let gitDirectory = dotGit;
  const pointer = await readSmall(dotGit);
  // Null for a `.git` directory, which is no file to read.
  if (typeof pointer === "string") {
    const match = /^gitdir: (.+)\n?$/u.exec(pointer);
    if (match === null) return undefined;
    gitDirectory = resolve(root, match[1]!);
  }
  const common = await readSmall(resolve(gitDirectory, "commondir"));
  if (common === null) return undefined;
  const commonDirectory =
    common === undefined ? gitDirectory : resolve(gitDirectory, common.trim());
  if ((await readSmall(resolve(commonDirectory, "reftable", "tables.list"))) !== undefined)
    return undefined;
  const head = (await readSmall(resolve(gitDirectory, "HEAD")))?.trim();
  return head === undefined ? undefined : { head, gitDirectory, commonDirectory };
}

function symbolicRef(head: string): string | undefined {
  const ref = /^ref: (.+)$/u.exec(head)?.[1];
  return ref === undefined || !REF.test(ref) || ref.includes("..") || ref.endsWith(".invalid")
    ? undefined
    : ref;
}

/**
 * The checked-out branch read from the repository's files, as `git symbolic-ref --short HEAD`
 * names it: null on a detached HEAD, and undefined when Git must answer, as for HEAD itself or a
 * symbolic ref outside `refs/heads/`. An unborn branch is named too, as Git names it.
 */
export async function gitCheckedOutBranchFromFiles(
  root: string,
): Promise<string | null | undefined> {
  const found = await headFromFiles(root);
  if (found === undefined) return undefined;
  if (COMMIT.test(found.head)) return null;
  const ref = symbolicRef(found.head);
  return ref?.startsWith("refs/heads/") === true ? ref.slice("refs/heads/".length) : undefined;
}

/**
 * HEAD read from the repository's files, as `git rev-parse` would resolve it, or undefined when
 * anything is unusual: a repository override such as `GIT_DIR`, a reftable store, a symbolic chain, or a ref this reader
 * cannot find, so the caller asks Git. A snapshot reads HEAD twice; each `git` process cost about
 * 10 ms on every prompt and Stop.
 */
export async function gitHeadFromFiles(root: string): Promise<string | undefined> {
  const found = await headFromFiles(root);
  if (found === undefined) return undefined;
  const { head, gitDirectory, commonDirectory } = found;
  if (COMMIT.test(head)) return head;
  const ref = symbolicRef(head);
  if (ref === undefined) return undefined;
  for (const directory of [gitDirectory, commonDirectory]) {
    const loose = await readSmall(resolve(directory, ref));
    // An unread ref file may hold a newer commit than packed-refs, so Git answers for it.
    if (loose === null) return undefined;
    if (loose !== undefined) return COMMIT.test(loose.trim()) ? loose.trim() : undefined;
  }
  for (const line of ((await readSmall(resolve(commonDirectory, "packed-refs"))) ?? "").split(
    "\n",
  )) {
    const [commit, name] = line.split(" ");
    if (name === ref && commit !== undefined && COMMIT.test(commit)) return commit;
  }
  return undefined;
}

/**
 * The commits a merge in progress is bringing in, read from the checkout's `MERGE_HEAD` file: empty
 * when no merge waits for its commit, undefined when the files do not say.
 */
export async function gitMergeHeadsFromFiles(root: string): Promise<string[] | undefined> {
  const found = await headFromFiles(root);
  if (found === undefined) return undefined;
  const waiting = await readSmall(resolve(found.gitDirectory, "MERGE_HEAD"));
  if (waiting === undefined) return [];
  const heads = (waiting ?? "").split("\n").filter((line) => line !== "");
  return heads.length > 0 && heads.every((head) => COMMIT.test(head)) ? heads : undefined;
}

/**
 * What a snapshot records of Git: the commit each file was seen at, and the commits a merge that
 * waits for its commit is bringing in. Each is absent when there is none or Git's files do not say.
 */
export async function snapshotCoordinates(
  root: string,
  files: Readonly<Record<string, string>>,
  head: string | undefined,
): Promise<{
  gitEntry: string | null;
  commits?: Record<string, string>;
  mergeHeads?: string[];
}> {
  const gitEntry = await gitEntryIdentity(root);
  if (head === undefined) return { gitEntry };
  const mergeHeads = (await gitMergeHeadsFromFiles(root)) ?? [];
  return {
    gitEntry,
    commits: Object.fromEntries(Object.keys(files).map((path) => [path, head])),
    ...(mergeHeads.length === 0 ? {} : { mergeHeads }),
  };
}

/** The kind of Git's entry, and what a file or link of it says; a folder's content is Git's own. */
async function gitEntryIdentity(root: string): Promise<string | null> {
  const path = resolve(root, GIT_ENTRY);
  try {
    const entry = await lstat(path);
    if (entry.isDirectory()) return "directory";
    if (!entry.isFile() && !entry.isSymbolicLink()) return "unsupported-entry";
    const said = entry.isFile() ? await readFile(path) : `symlink\0${await readlink(path)}`;
    return `sha256:${createHash("sha256").update(said).digest("hex")}`;
  } catch (error) {
    if (isAbsent(error)) return null;
    throw gitEntryUnreadable(error);
  }
}

const gitEntryUnreadable = (cause: unknown) =>
  new RepositorySnapshotError("The root's .git entry could not be read.", {
    cause,
    fault: "git_entry_unreadable",
  });

/** Git's own limits on the HEAD read, which prints one commit. */
const HEAD_LIMIT_MS = 5_000;
const HEAD_LIMIT_BYTES = 4096;

/**
 * The directory above a root that has its own `.git`, or undefined for any other root. Git walks up
 * past a `.git` it cannot read, so without this ceiling a damaged repository would answer with the
 * one around it.
 */
async function ownRepositoryCeiling(root: string): Promise<string | undefined> {
  if (REPOSITORY_OVERRIDES.some((name) => process.env[name] !== undefined)) return undefined;
  try {
    await lstat(resolve(root, ".git"));
    return dirname(await realpath(root));
  } catch (error) {
    if (isAbsent(error)) return undefined;
    throw gitEntryUnreadable(error);
  }
}

type HeadCommand = "rev-parse --verify HEAD" | "symbolic-ref --quiet HEAD";

/**
 * Why Git gave no answer, as the capture's typed failure, or undefined when Git ended with its own
 * exit code. Git's own text stays out (ADR-0465).
 */
function headReadFailure(
  error: unknown,
  command: HeadCommand,
  limitMs: number,
): RepositorySnapshotError | undefined {
  const failure = (error ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown };
  if (typeof failure.code === "number") return undefined;
  if (failure.killed === true && typeof failure.code !== "string")
    return limitMs < HEAD_LIMIT_MS
      ? new RepositorySnapshotError(
          `git ${command} was stopped when the snapshot deadline ran out, after ${limitMs} ms.`,
          undefined,
          "repository_snapshot_deadline_exceeded",
        )
      : new RepositorySnapshotError(`git ${command} was stopped at its own ${limitMs} ms limit.`, {
          fault: "git_head_timed_out",
        });
  const reason = [failure.code, failure.signal].find((value) => typeof value === "string");
  return new RepositorySnapshotError(`git ${command} gave no answer (${reason ?? "unknown"}).`, {
    fault: "git_head_unanswered",
    ...(reason === undefined ? {} : { systemCode: reason }),
  });
}

/** Git's answer about HEAD, or its rejection when it ended with its own exit code. */
async function askGitHead(
  root: string,
  command: HeadCommand,
  deadlineMs: number | undefined,
  ceiling: string | undefined,
): Promise<{ answer: string } | { refused: unknown }> {
  const limitMs = gitTimeout(HEAD_LIMIT_MS, deadlineMs);
  try {
    const answer = await runSnapshotGit(["-C", root, ...command.split(" ")], {
      limitMs,
      maxBuffer: HEAD_LIMIT_BYTES,
      env: {
        ...process.env,
        LC_ALL: "C",
        ...(ceiling === undefined ? {} : { GIT_CEILING_DIRECTORIES: ceiling }),
      },
    });
    return { answer: answer.trim() };
  } catch (error) {
    const failure = headReadFailure(error, command, limitMs);
    if (failure !== undefined) throw failure;
    return { refused: error };
  }
}

/**
 * A snapshot pins the observed commit. Blob digest comparison still rejects dirty former bytes.
 * Undefined means there is no commit: a root in no repository, or a HEAD that names a branch
 * without one. A read Git could not finish and a HEAD Git cannot read reject instead, so neither looks
 * like a repository without a commit. A branch whose ref file was lost still does: Git answers
 * the same for it and for an unborn branch.
 */
export async function repositorySnapshotGitHead(
  root: string,
  deadlineMs?: number,
): Promise<string | undefined> {
  const fromFiles = await gitHeadFromFiles(root);
  if (fromFiles !== undefined) return fromFiles;
  const ceiling = await ownRepositoryCeiling(root);
  const read = await askGitHead(root, "rev-parse --verify HEAD", deadlineMs, ceiling);
  if ("answer" in read) {
    if (COMMIT.test(read.answer)) return read.answer;
    throw new RepositorySnapshotError(
      `git rev-parse --verify HEAD exited with 0 but named no commit (${Buffer.byteLength(read.answer)} bytes).`,
      { fault: "git_head_not_a_commit" },
    );
  }
  if (gitFoundNoRepository(read.refused)) {
    if (ceiling === undefined) return undefined;
    throw new RepositorySnapshotError("Git reads no repository at a root that has a .git entry.", {
      fault: "git_repository_unreadable",
    });
  }
  // Git names the branch of an unborn HEAD, and fails when it cannot read HEAD or its ref.
  const branch = await askGitHead(root, "symbolic-ref --quiet HEAD", deadlineMs, ceiling);
  if ("answer" in branch) return undefined;
  throw new RepositorySnapshotError("Git could not read HEAD or the ref it names.", {
    fault: "git_head_unreadable",
  });
}
