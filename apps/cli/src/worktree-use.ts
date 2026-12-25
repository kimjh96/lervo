// When something last used a worktree, and which of its directories a tool can make again: what the
// tidying of resting places decides by (ADR-0888, ADR-0964).
import { lstat, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { tagged, toolMarks } from "./conversation-worktree-marks.js";
import { outputMarkMemory } from "./output-mark-memory.js";
import type { PlaceLook } from "./resting-output.js";
import { runGit } from "./workspace-base-git.js";
import { ignoredEntries, listed } from "./worktree-listing.js";

/** Where a cleared directory goes first, in the worktree's own Git directory. */
const CLEARED = "lervo-cleared-output";

/** When the path itself last changed; 0 when nothing stands there. */
const changedAt = (path: string) =>
  lstat(path).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );
const latest = (times: readonly number[]) => times.reduce((a, b) => Math.max(a, b), 0);

export const gitDirectoryOf = (worktree: string) =>
  runGit(worktree, ["rev-parse", "--absolute-git-dir"]);

/** The worktree's directory for what a pass cleared and is about to delete. */
export const clearedOutputIn = async (worktree: string) =>
  resolve(await gitDirectoryOf(worktree), CLEARED);

/** When a tool last wrote at the top of a directory it marked, or the directory itself changed. */
async function writtenAt(directory: string): Promise<number> {
  const entries = await readdir(directory);
  const times = await Promise.all(entries.map((entry) => changedAt(resolve(directory, entry))));
  return latest([await changedAt(directory), ...times]);
}

/**
 * The last sign of use of one worktree, and its output: each directory a tool marked, or that holds
 * only what tags covered at the same path in this repository.
 */
export async function lookAtWorktree(worktree: string): Promise<PlaceLook> {
  const git = await gitDirectoryOf(worktree);
  // What a pass that was stopped had moved out is of no use to anyone.
  await rm(resolve(git, CLEARED), { recursive: true, force: true }).catch(() => undefined);
  const isMarked = await toolMarks(worktree, new Set(await listed(worktree, "--cached")));
  const memory = await outputMarkMemory(worktree);
  const marked: { worktree: string; path: string }[] = [];
  const times = [
    await changedAt(resolve(git, "index")),
    await changedAt(resolve(git, "logs/HEAD")),
  ];
  for (const path of await ignoredEntries(worktree)) {
    if (!path.endsWith("/")) continue;
    if (await isMarked(path)) {
      if (await tagged(resolve(worktree, path))) await memory.learn(path);
    } else if (!(await memory.covers(path))) continue;
    marked.push({ worktree, path });
    times.push(await writtenAt(resolve(worktree, path)));
  }
  await memory.keep();
  return { usedAt: latest(times), marked };
}
