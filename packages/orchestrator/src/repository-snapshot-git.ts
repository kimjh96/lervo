import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { runSnapshotGit } from "./repository-snapshot-git-run.js";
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

/** The checkout's Git directories and its HEAD file, or undefined when Git must answer. */
async function headFromFiles(
  root: string,
): Promise<{ head: string; gitDirectory: string; commonDirectory: string } | undefined> {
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

/**
 * Why Git gave no HEAD, as the capture's typed failure, or undefined when Git ended with its own
 * exit code: that is how it says there is no commit yet, or no repository. Git's own text stays
 * out (ADR-0465).
 */
function headReadFailure(error: unknown, limitMs: number): RepositorySnapshotError | undefined {
  const failure = (error ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown };
  if (typeof failure.code === "number") return undefined;
  if (failure.killed === true && typeof failure.code !== "string")
    return limitMs < HEAD_LIMIT_MS
      ? new RepositorySnapshotError(
          `git rev-parse --verify HEAD was stopped when the snapshot deadline ran out, after ${limitMs} ms.`,
          undefined,
          "repository_snapshot_deadline_exceeded",
        )
      : new RepositorySnapshotError(
          `git rev-parse --verify HEAD was stopped at its own ${limitMs} ms limit.`,
        );
  const reason = [failure.code, failure.signal].find((value) => typeof value === "string");
  return new RepositorySnapshotError(
    `git rev-parse --verify HEAD gave no answer (${reason ?? "unknown"}).`,
  );
}

/**
 * A snapshot pins the observed commit. Blob digest comparison still rejects dirty former bytes.
 * Undefined means there is no commit. A read Git could not finish rejects instead, so a timeout
 * never looks like a repository without one.
 */
export async function repositorySnapshotGitHead(
  root: string,
  deadlineMs?: number,
): Promise<string | undefined> {
  const fromFiles = await gitHeadFromFiles(root);
  if (fromFiles !== undefined) return fromFiles;
  const limitMs = gitTimeout(HEAD_LIMIT_MS, deadlineMs);
  let head: string;
  try {
    const run = { limitMs, maxBuffer: HEAD_LIMIT_BYTES };
    head = (await runSnapshotGit(["-C", root, "rev-parse", "--verify", "HEAD"], run)).trim();
  } catch (error) {
    const failure = headReadFailure(error, limitMs);
    if (failure === undefined) return undefined;
    throw failure;
  }
  if (COMMIT.test(head)) return head;
  throw new RepositorySnapshotError(
    `git rev-parse --verify HEAD exited with 0 but named no commit (${Buffer.byteLength(head)} bytes).`,
  );
}
