// ADR-0695, "No race with a join": what a join or open does with a workspace the conversation
// sweep marked. While the sweep removes the worktree (`retiring`), it waits for the removal to end,
// so a restore never meets `git worktree remove` at the same path. Once the sweep removed it
// (`retired`), it brings the worktree back from the mark before going on. A workspace the owner
// retired (`retiredAt`) is never brought back: the owner removed it on purpose.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { CommandFailure } from "./command-error-output.js";
import { forgetSweptMark, sweptMarkOf } from "./conversation-sweep-marks.js";
import type { SweptMark } from "./swept-mark.js";

/** How long a join or open waits for a removal in progress (ADR-0695). */
export const RETIRING_WAIT_MS = 30_000;
const RETIRING_POLL_MS = 250;

/** What settling a mark reads and changes, so tests can run it without Git or a clock. */
export interface SweptRestoreEffects {
  /** The sweep's mark on the workspace, or null. */
  mark(): Promise<SweptMark | null>;
  /** Whether the owner retired the workspace, which no mention undoes. */
  ownerRetired(): Promise<boolean>;
  branchExists(branch: string): Promise<boolean>;
  /** Whether the repository lists a worktree at `path`, such as one another join just added. */
  hasWorktree(path: string): Promise<boolean>;
  /** `git worktree add <path> <branch>`, or `--detach <path> <head>` when the branch is gone. */
  addWorktree(path: string, target: { branch: string } | { head: string }): Promise<void>;
  /** `sha256:<hex>` of a file's bytes, or null when it cannot be read. */
  contentHash(path: string): Promise<string | null>;
  restoreWorkstream(from: string, worktree: string): Promise<void>;
  clearMark(): Promise<void>;
  now(): number;
  sleep(milliseconds: number): Promise<void>;
}

/** What settling did: nothing to do, or the worktree back, with or without its workstream copy. */
export type SweptSettlement = "unmarked" | "restored" | "restored_without_workstream";

/**
 * Settles the sweep's mark on a workspace before a join, open, or send resumes it: waits out a
 * removal in progress, at most `RETIRING_WAIT_MS`, then fails with `workspace_retiring`, and
 * brings a removed worktree back. A copy whose bytes no longer match its hash stays unrestored.
 * Reading a conversation never calls this, so reading never undoes a removal.
 */
export async function settleSweptMark(
  workspaceId: string,
  effects: SweptRestoreEffects,
  waitMs = RETIRING_WAIT_MS,
): Promise<SweptSettlement> {
  const deadline = effects.now() + waitMs;
  let mark = await effects.mark();
  while (mark?.state === "retiring") {
    if (effects.now() >= deadline)
      throw new CommandFailure(
        "workspace_retiring",
        "Lervo is removing this finished conversation's worktree and the removal did not end in time. Send the turn again; the next sweep settles the removal.",
        { workspaceId },
      );
    await effects.sleep(RETIRING_POLL_MS);
    mark = await effects.mark();
  }
  if (mark === null || (await effects.ownerRetired())) return "unmarked";
  // Another join or open of the same conversation may have brought it back meanwhile: a worktree
  // already at the path, before or after a failed add, is that restore, not a failure.
  if (await effects.hasWorktree(mark.path)) {
    await effects.clearMark();
    return "restored";
  }
  try {
    await effects.addWorktree(
      mark.path,
      (await effects.branchExists(mark.branch)) ? { branch: mark.branch } : { head: mark.head },
    );
  } catch (error) {
    if (!(await effects.hasWorktree(mark.path))) throw error;
    await effects.clearMark();
    return "restored";
  }
  const copy = mark.workstreamCopy;
  const intact = copy !== null && (await effects.contentHash(copy.path)) === copy.contentHash;
  if (intact) await effects.restoreWorkstream(copy.path, mark.path);
  await effects.clearMark();
  return copy === null || intact ? "restored" : "restored_without_workstream";
}

const execute = promisify(execFile);
/** The prefix of a worktree's line in `git worktree list --porcelain`. */
const WORKTREE = "worktree ";

/** The real path of `path`, through its nearest existing parent when it does not exist yet. */
async function realPath(path: string): Promise<string> {
  const absolute = resolve(path);
  const real = await realpath(absolute).catch(() => null);
  if (real !== null) return real;
  const parent = dirname(absolute);
  return parent === absolute ? absolute : resolve(await realPath(parent), basename(absolute));
}

async function git(root: string, arguments_: string[]): Promise<void> {
  await execute("git", ["-C", root, ...arguments_], { encoding: "utf8" });
}

/** The host's effects for one workspace of the repository at `root`. */
export function sweptRestoreEffects(
  recordsPath: string,
  workspaceId: string,
  root: string,
  ownerRetired: () => Promise<boolean>,
): SweptRestoreEffects {
  return {
    mark: () => sweptMarkOf(recordsPath, workspaceId),
    ownerRetired,
    branchExists: (branch) =>
      git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
        () => true,
        () => false,
      ),
    async hasWorktree(path) {
      const listed = await execute("git", ["-C", root, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      }).then(
        ({ stdout }) => stdout,
        () => "",
      );
      // Git lists each worktree by its real path, so a home reached through a symlink matches too.
      const names = new Set([path, resolve(path), await realPath(path)]);
      return listed
        .split("\n")
        .some((line) => line.startsWith(WORKTREE) && names.has(line.slice(WORKTREE.length)));
    },
    async addWorktree(path, target) {
      await git(
        root,
        "branch" in target
          ? ["worktree", "add", path, target.branch]
          : ["worktree", "add", "--detach", path, target.head],
      );
    },
    contentHash: (path) =>
      readFile(path).then(
        (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        () => null,
      ),
    async restoreWorkstream(from, worktree) {
      const directory = resolve(worktree, ".lervo/state/workstreams");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await copyFile(from, resolve(directory, "current.json"));
    },
    clearMark: () => forgetSweptMark(recordsPath, workspaceId),
    now: () => Date.now(),
    sleep: (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
  };
}

/**
 * Before a join, open, or send resumes a workspace (ADR-0695): settles the sweep's mark, so a
 * worktree the sweep removed comes back. One the owner removed (`retiredAt`) stays removed.
 */
export async function settleSweptWorkspace(
  recordsPath: string,
  workspaceId: string,
  root: string,
  record: { retiredAt?: string },
): Promise<SweptSettlement> {
  const ownerRetired = async () => record.retiredAt !== undefined;
  return settleSweptMark(
    workspaceId,
    sweptRestoreEffects(recordsPath, workspaceId, root, ownerRetired),
  );
}

/**
 * Where a reader finds a workspace the sweep removed: the path its mark records, which the
 * provider's own records are kept by. Reading never restores; null when nothing marks it.
 */
export async function sweptWorktreePath(
  recordsPath: string,
  workspaceId: string,
  record: { retiredAt?: string },
): Promise<string | null> {
  if (record.retiredAt !== undefined) return null;
  return (await sweptMarkOf(recordsPath, workspaceId))?.path ?? null;
}
