import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitFoundNoRepository, runSnapshotGit } from "./repository-snapshot-git-run.js";
import { RepositorySnapshotError } from "./repository-snapshot-policy.js";

/** A Git child process timeout: its own limit, cut to what remains of the snapshot deadline. */
export function gitTimeout(maximumMs: number, deadlineMs?: number): number {
  return Math.max(1, Math.min(maximumMs, Math.ceil((deadlineMs ?? Infinity) - performance.now())));
}

const COMMIT = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/u;
const REF = /^refs\/[A-Za-z0-9._/-]+$/u;
/** Variables that make Git resolve another repository or ref than its files at `root`. */
const REPOSITORY_OVERRIDES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_NAMESPACE"];

async function readSmall(path: string): Promise<string | undefined> {
  try {
    const content = await readFile(path, "utf8");
    return content.length <= 64 * 1024 ? content : undefined;
  } catch {
    return undefined;
  }
}

interface CheckoutHead {
  head: string;
  gitDirectory: string;
  commonDirectory: string;
}

/** The checkout's Git directories and its HEAD file, or undefined when the root holds none. */
async function checkoutHead(root: string): Promise<CheckoutHead | undefined> {
  if (REPOSITORY_OVERRIDES.some((name) => process.env[name] !== undefined)) return undefined;
  const dotGit = resolve(root, ".git");
  let gitDirectory = dotGit;
  const pointer = await readSmall(dotGit);
  if (pointer !== undefined) {
    const match = /^gitdir: (.+)\n?$/u.exec(pointer);
    if (match === null) return undefined;
    gitDirectory = resolve(root, match[1]!);
  }
  const common = await readSmall(resolve(gitDirectory, "commondir"));
  const commonDirectory =
    common === undefined ? gitDirectory : resolve(gitDirectory, common.trim());
  const head = (await readSmall(resolve(gitDirectory, "HEAD")))?.trim();
  return head === undefined ? undefined : { head, gitDirectory, commonDirectory };
}

/** The checkout's HEAD file, or undefined when Git must answer, as for a reftable store. */
async function headFromFiles(root: string): Promise<CheckoutHead | undefined> {
  const found = await checkoutHead(root);
  if (found === undefined) return undefined;
  const tables = await readSmall(resolve(found.commonDirectory, "reftable", "tables.list"));
  return tables === undefined ? found : undefined;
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
    const loose = (await readSmall(resolve(directory, ref)))?.trim();
    if (loose !== undefined) return COMMIT.test(loose) ? loose : undefined;
  }
  for (const line of ((await readSmall(resolve(commonDirectory, "packed-refs"))) ?? "").split(
    "\n",
  )) {
    const [commit, name] = line.split(" ");
    if (name === ref && commit !== undefined && COMMIT.test(commit)) return commit;
  }
  return undefined;
}

/** Git's own limits on the HEAD read, which prints one commit. */
const HEAD_LIMIT_MS = 5_000;
const HEAD_LIMIT_BYTES = 4096;

/** What Git takes for a HEAD file. With any other text it looks for a repository above the root. */
const HEAD_FILE = /^(?:[a-f0-9]{40}|[a-f0-9]{64}|ref:\s*refs\/.*)$/u;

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
      : new RepositorySnapshotError(`git ${command} was stopped at its own ${limitMs} ms limit.`);
  const reason = [failure.code, failure.signal].find((value) => typeof value === "string");
  return new RepositorySnapshotError(`git ${command} gave no answer (${reason ?? "unknown"}).`);
}

/** Git's answer about HEAD, or its rejection when it ended with its own exit code. */
async function askGitHead(
  root: string,
  command: HeadCommand,
  deadlineMs: number | undefined,
): Promise<{ answer: string } | { refused: unknown }> {
  const limitMs = gitTimeout(HEAD_LIMIT_MS, deadlineMs);
  try {
    const answer = await runSnapshotGit(["-C", root, ...command.split(" ")], {
      limitMs,
      maxBuffer: HEAD_LIMIT_BYTES,
      env: { ...process.env, LC_ALL: "C" },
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
 * Undefined means there is no commit: a plain directory, or a HEAD that names a branch without
 * one. A read Git could not finish and a HEAD Git cannot read reject instead, so neither looks
 * like a repository without a commit. A branch whose ref file was lost still does: Git answers
 * the same for it and for an unborn branch.
 */
export async function repositorySnapshotGitHead(
  root: string,
  deadlineMs?: number,
): Promise<string | undefined> {
  const fromFiles = await gitHeadFromFiles(root);
  if (fromFiles !== undefined) return fromFiles;
  const file = await checkoutHead(root);
  if (file !== undefined && !HEAD_FILE.test(file.head))
    throw new RepositorySnapshotError("The Git HEAD file names neither a commit nor a ref.");
  const read = await askGitHead(root, "rev-parse --verify HEAD", deadlineMs);
  if ("answer" in read) {
    if (COMMIT.test(read.answer)) return read.answer;
    throw new RepositorySnapshotError(
      `git rev-parse --verify HEAD exited with 0 but named no commit (${Buffer.byteLength(read.answer)} bytes).`,
    );
  }
  if (gitFoundNoRepository(read.refused)) {
    if (file === undefined) return undefined;
    throw new RepositorySnapshotError("Git reads no repository at a root that has a HEAD file.");
  }
  // Git names the branch of an unborn HEAD, and fails when it cannot read HEAD or its ref.
  const branch = await askGitHead(root, "symbolic-ref --quiet HEAD", deadlineMs);
  if ("answer" in branch) return undefined;
  throw new RepositorySnapshotError("Git could not read HEAD or the ref it names.");
}
