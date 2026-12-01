// ADR-0695, "No race with a join": what a join or open does with a workspace the conversation
// sweep marked. While the sweep removes the worktree (`retiring`), it waits for the removal to end,
// so a restore never meets `git worktree remove` at the same path. Once the sweep removed it
// (`retired`), it brings the worktree back from the mark before going on. A workspace the owner
// retired (`retiredAt`) is never brought back: the owner removed it on purpose.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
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
 * Settles the sweep's mark on a workspace before a join or open uses its worktree: waits out a
 * removal in progress, at most `RETIRING_WAIT_MS`, then fails with `workspace_retiring`, and
 * brings a removed worktree back. A copy whose bytes no longer match its hash stays unrestored.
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
  await effects.addWorktree(
    mark.path,
    (await effects.branchExists(mark.branch)) ? { branch: mark.branch } : { head: mark.head },
  );
  const copy = mark.workstreamCopy;
  const intact = copy !== null && (await effects.contentHash(copy.path)) === copy.contentHash;
  if (intact) await effects.restoreWorkstream(copy.path, mark.path);
  await effects.clearMark();
  return copy === null || intact ? "restored" : "restored_without_workstream";
}

const execute = promisify(execFile);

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
