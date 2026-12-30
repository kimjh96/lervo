// The files closes carried out of worktrees (ADR-0868), as places of the bound on resting output
// (ADR-1122). Each directory a close carried to is one, at rest since the close. In it, what tags
// covered at the same path in worktrees of its repository (ADR-0926) can be made again; the rest
// may be the only copy, so it stays for its 30 days.
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

import {
  carriedDirectories,
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  isCarriedDirectory,
  readConversationCleanupReport,
  standsStill,
} from "./conversation-cleanup-report.js";
import { outputMarkMemory } from "./output-mark-memory.js";
import type { FoundOutput, OutputPlace } from "./resting-output.js";
import { runGit } from "./workspace-base-git.js";

export interface ClosedPlace extends OutputPlace {
  readonly repositoryRoot: string;
  /** The commit the worktree had when it closed, which the record keeps in Git. */
  readonly closedHead: string;
}

/** Where a cleared directory goes first, beside the directories of the conversations. */
export const clearedCarriedOutput = () => resolve(closedWorktreeFilesDirectory(), "cleared-output");

export const isClosedPlace = (directory: string) =>
  isCarriedDirectory(closedWorktreeFilesDirectory(), directory);

/**
 * The places of the worktrees that closed. One that still stands, because its close goes on or
 * died, gets its files back or is closed again, so its files are no place yet. A report that does
 * not read counts as one unread.
 */
export async function closedWorktreePlaces(): Promise<{
  readonly places: readonly ClosedPlace[];
  readonly unread: number;
}> {
  const reading = await readConversationCleanupReport(conversationCleanupReportPath());
  if (reading.status !== "read") return { places: [], unread: reading.status === "absent" ? 0 : 1 };
  const places: ClosedPlace[] = [];
  for (const { removedAt, worktrees } of reading.report.removed)
    for (const closed of worktrees) {
      const directories = carriedDirectories(closed).filter(isClosedPlace);
      if (directories.length === 0 || (await standsStill(closed))) continue;
      const { repositoryRoot, head: closedHead } = closed;
      const usedAt = Date.parse(removedAt);
      for (const worktree of directories)
        places.push({ worktree, worktrees: [worktree], usedAt, repositoryRoot, closedHead });
    }
  return { places, unread: 0 };
}

/** Whether the path leads to a place under `base` without passing a link on the way. */
async function standsUnder(base: string, path: string): Promise<boolean> {
  const place = resolve(base, path);
  return place.startsWith(`${base}${sep}`) && (await realpath(place)) === place;
}

/**
 * What of a closed worktree's files can be made again. Only a directory that was carried whole
 * counts: where the worktree's commit holds a file under the path, Git did not ignore all of it, so
 * the close carried single files out of it, and each may be the only copy. Nobody uses the files
 * where they are, so each rests since the close.
 */
export async function lookAtClosedPlace({
  worktree,
  repositoryRoot,
  closedHead,
  usedAt,
}: ClosedPlace): Promise<FoundOutput[]> {
  const memory = await outputMarkMemory(repositoryRoot, worktree);
  const base = await realpath(worktree);
  const paths: string[] = [];
  for (const path of await memory.covered()) if (await standsUnder(base, path)) paths.push(path);
  if (paths.length === 0) return [];
  const listing = ["ls-tree", "-r", "-z", "--name-only", "--full-tree", closedHead, "--"];
  const tracked = (await runGit(repositoryRoot, [...listing, ...paths])).split("\0");
  const whole = paths.filter((path) => !tracked.some((file) => file.startsWith(path)));
  const use = { directory: worktree, at: usedAt };
  return whole.map((path) => ({
    worktree,
    path,
    kind: "installed",
    uses: [use],
    worktreeUse: use,
  }));
}
