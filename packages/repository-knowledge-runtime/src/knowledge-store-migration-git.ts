// The Git boundary of the knowledge store migration: reading the base tree, blobs, a publication
// pull request's changes, and each moved file's history, and building the cleanup branch. Reads
// never touch the working tree or refs; only `cleanupBranch` writes, inside its own worktree.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { baseBranchRef } from "./checkout-base-branch.js";
import { revertKnowledgeCleanup } from "./knowledge-store-migration-revert.js";

const execute = promisify(execFile);
const HISTORY_CONCURRENCY = 8;

export class KnowledgeStoreMigrationGitError extends Error {
  constructor(
    readonly operation: string,
    options?: ErrorOptions,
  ) {
    super(`Knowledge migration Git ${operation} failed.`, options);
    this.name = "KnowledgeStoreMigrationGitError";
  }
}

async function git(
  root: string,
  args: string[],
  operation: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 300_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
    });
    return stdout;
  } catch (error) {
    throw new KnowledgeStoreMigrationGitError(operation, { cause: error });
  }
}

/** The mode Git gives a symbolic link; its blob is the link's target. */
export const GIT_SYMLINK_MODE = "120000";

export interface GitTreeEntry {
  path: string;
  mode: string;
  blob: string;
  size: number;
}

/** The default branch of `remote` as the clone recorded it, or null when it recorded none. */
export async function remoteHeadBranch(root: string, remote: string): Promise<string | null> {
  try {
    const ref = (
      await git(root, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`], "base")
    ).trim();
    return ref.slice(`refs/remotes/${remote}/`.length) || null;
  } catch {
    return null;
  }
}

/**
 * Fetches the base branch and returns the commit Lervo reads it from: the remote's, or the local
 * branch's when that holds commits the remote's lacks. A fetch that fails is no failure when the
 * local branch exists, since a repository that is never pushed is read from its own history.
 */
export async function fetchBaseRevision(
  root: string,
  remote: string,
  branch: string,
): Promise<{ revision: string; local: boolean }> {
  const fetched = await git(root, ["fetch", "--quiet", "--no-tags", remote, branch], "fetch").then(
    () => null,
    (error: unknown) => error,
  );
  const base = await baseBranchRef(root, branch, remote);
  if (base === null || (fetched !== null && !base.local)) throw fetched ?? baseMissing();
  const revision = (
    await git(root, ["rev-parse", "--verify", `${base.ref}^{commit}`], "base")
  ).trim();
  return { revision, local: base.local };
}

const baseMissing = () => new KnowledgeStoreMigrationGitError("base");

/** Fetches a branch of `remote`, such as a restore branch, and returns its commit there. */
export async function fetchRemoteRevision(
  root: string,
  remote: string,
  branch: string,
): Promise<string> {
  await git(root, ["fetch", "--quiet", "--no-tags", remote, branch], "fetch");
  return (
    await git(root, ["rev-parse", "--verify", `${remote}/${branch}^{commit}`], "base")
  ).trim();
}

/** Fetches one commit, such as a pull request head, into the object database only. */
export async function fetchRevision(root: string, remote: string, revision: string): Promise<void> {
  await git(root, ["fetch", "--quiet", "--no-tags", remote, revision], "fetch");
}

/** Every tracked entry of a commit under the given roots, with its mode, blob, and size. */
export async function treeEntries(
  root: string,
  revision: string,
  roots: readonly string[],
): Promise<GitTreeEntry[]> {
  const output = await git(
    root,
    ["ls-tree", "-r", "-z", "--long", "--full-tree", revision, "--", ...roots],
    "tree",
  );
  return output
    .split("\0")
    .filter(Boolean)
    .flatMap((line) => {
      const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64}) +(-|\d+)\t(.+)$/su.exec(line);
      if (match === null || match[2] !== "blob") return [];
      return [
        {
          mode: match[1]!,
          blob: match[3]!,
          size: match[4] === "-" ? 0 : Number(match[4]),
          path: match[5]!,
        },
      ];
    });
}

/** Reads many blobs through one `git cat-file --batch`; the map is keyed by blob ID. */
export function readBlobs(root: string, blobs: readonly string[]): Promise<Map<string, Buffer>> {
  const unique = [...new Set(blobs)];
  if (unique.length === 0) return Promise.resolve(new Map());
  return new Promise((resolveRead, reject) => {
    const child = spawn("git", ["-C", root, "cat-file", "--batch"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) =>
      reject(new KnowledgeStoreMigrationGitError("blob", { cause: error })),
    );
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new KnowledgeStoreMigrationGitError("blob"));
        return;
      }
      const output = Buffer.concat(chunks);
      const blobsById = new Map<string, Buffer>();
      let offset = 0;
      for (const blob of unique) {
        const newline = output.indexOf(0x0a, offset);
        const header = output.subarray(offset, newline).toString("utf8").split(" ");
        if (header[1] !== "blob") {
          reject(new KnowledgeStoreMigrationGitError("blob"));
          return;
        }
        const size = Number(header[2]);
        blobsById.set(blob, output.subarray(newline + 1, newline + 1 + size));
        offset = newline + 1 + size + 1;
      }
      resolveRead(blobsById);
    });
    child.stdin.end(`${unique.join("\n")}\n`);
  });
}

/** Paths a commit range adds or changes, and paths it deletes, under the given roots. */
export async function changedPaths(
  root: string,
  base: string,
  head: string,
  roots: readonly string[],
): Promise<{ changed: string[]; deleted: string[] }> {
  const output = await git(
    root,
    ["diff", "--name-status", "-z", "--no-renames", `${base}...${head}`, "--", ...roots],
    "diff",
  );
  const fields = output.split("\0").filter(Boolean);
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2)
    (fields[index] === "D" ? deleted : changed).push(fields[index + 1]!);
  return { changed, deleted };
}

export interface GitFileCommit {
  sha: string;
  committedAt: string;
  authorEmail: string;
}

/** One file's history through renames (`git log --follow`), newest first. */
export async function fileHistory(
  root: string,
  revision: string,
  path: string,
): Promise<GitFileCommit[]> {
  const output = await git(
    root,
    ["log", "--follow", "--format=%H%x1f%cI%x1f%ae%x1e", revision, "--", path],
    "history",
  );
  return output
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [sha, committedAt, authorEmail] = record.split("\x1f");
      return { sha: sha!, committedAt: committedAt!, authorEmail: authorEmail ?? "" };
    });
}

/** Every path's history, at most a few `git log` processes at a time. */
export async function filesHistory(
  root: string,
  revision: string,
  paths: readonly string[],
): Promise<Map<string, GitFileCommit[]>> {
  const histories = new Map<string, GitFileCommit[]>();
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const path = paths[next++]!;
      histories.set(path, await fileHistory(root, revision, path));
    }
  };
  await Promise.all(Array.from({ length: HISTORY_CONCURRENCY }, worker));
  return histories;
}

/** What the cleanup commit changes: files it removes and files it writes, by repository path. */
export interface KnowledgeCleanupChanges {
  remove: readonly string[];
  /** Text to write, or exact bytes with their Git mode, such as a restored symbolic link. */
  write: ReadonlyMap<string, string | { bytes: Uint8Array; mode: string }>;
}

export interface PushedCleanupBranch {
  /** The pushed commit, or `null` when the base already held every change; nothing was pushed. */
  commit: string | null;
  /** Files changed since the reverted commit where it changed them; each keeps its later text. */
  keptLaterChanges: string[];
}

/**
 * Builds the cleanup branch from the base revision in a temporary worktree, commits the changes,
 * and pushes it. The checkout the owner works in is never touched.
 */
export async function pushCleanupBranch(input: {
  repositoryRoot: string;
  remote: string;
  baseRevision: string;
  branch: string;
  message: string;
  changes: KnowledgeCleanupChanges;
  /** A commit to revert first, such as a merged cleanup pull request's merge commit. */
  revert?: string;
  /**
   * The commit the remote branch must still hold for the push to land, such as the head a change
   * was compared with. Without it, the push replaces whatever the branch holds now.
   */
  lease?: string;
}): Promise<PushedCleanupBranch> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-knowledge-cleanup-"));
  const worktree = join(directory, "worktree");
  await git(
    input.repositoryRoot,
    ["worktree", "add", "--quiet", "--detach", worktree, input.baseRevision],
    "worktree",
  );
  try {
    const keptLaterChanges =
      input.revert === undefined
        ? []
        : await revertKnowledgeCleanup(
            (args) => git(worktree, args, "revert"),
            worktree,
            input.revert,
          );
    const removed = [...input.changes.remove];
    for (let index = 0; index < removed.length; index += 512)
      await git(
        worktree,
        ["rm", "--quiet", "-r", "--ignore-unmatch", "--", ...removed.slice(index, index + 512)],
        "remove",
      );
    for (const [path, content] of input.changes.write) {
      await mkdir(dirname(join(worktree, path)), { recursive: true });
      await rm(join(worktree, path), { force: true });
      if (typeof content === "string") await writeFile(join(worktree, path), content, "utf8");
      else if (content.mode === "120000")
        await symlink(new TextDecoder("utf8").decode(content.bytes), join(worktree, path));
      else await writeFile(join(worktree, path), content.bytes);
      await git(worktree, ["add", "--", path], "stage");
    }
    // A base someone already returned by hand, such as with GitHub's Revert button.
    if ((await git(worktree, ["diff", "--cached", "--name-only"], "commit")).trim() === "")
      return { commit: null, keptLaterChanges };
    // The temporary worktree has no installed dependencies for repository hooks to run with; the
    // pull request's own checks run every one of them on this commit.
    await git(worktree, ["commit", "--quiet", "--no-verify", "-m", input.message], "commit");
    const commit = (await git(worktree, ["rev-parse", "HEAD"], "commit")).trim();
    // The lease names what the remote branch holds now, or that it must not exist: a temporary
    // worktree has no remote-tracking ref for a bare `--force-with-lease` to compare with.
    const remoteHead =
      input.lease ??
      (
        await git(
          input.repositoryRoot,
          ["ls-remote", input.remote, `refs/heads/${input.branch}`],
          "push",
        )
      )
        .split("\t")[0]!
        .trim();
    // The same holds for the push: the repository's pre-push check (ADR-0704) needs dependencies.
    await git(
      worktree,
      [
        "push",
        "--quiet",
        "--no-verify",
        `--force-with-lease=refs/heads/${input.branch}:${remoteHead}`,
        input.remote,
        `HEAD:refs/heads/${input.branch}`,
      ],
      "push",
    );
    return { commit, keptLaterChanges };
  } finally {
    await git(input.repositoryRoot, ["worktree", "remove", "--force", worktree], "worktree").catch(
      () => undefined,
    );
    await rm(directory, { recursive: true, force: true });
  }
}
