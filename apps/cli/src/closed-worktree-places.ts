// The files closes carried out of worktrees (ADR-0868), as places of the bound on resting output
// (ADR-1122). Each directory a close carried to is one, at rest since the close. In it, what tags
// covered at the same path in worktrees of its repository (ADR-0926) can be made again; the rest
// may be the only copy, so it stays for its 30 days.
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  carriedDirectories,
  closedWorktreeFilesDirectory,
  conversationCleanupReportPath,
  isCarriedDirectory,
  readConversationCleanupReport,
  standsStill,
} from "./conversation-cleanup-report.js";
import { outputMarkMemory } from "./output-mark-memory.js";
import type { OutputPlace, PlaceLook } from "./resting-output.js";

/** A place with the repository whose worktree it is, or was. */
export interface RepositoryPlace extends OutputPlace {
  readonly repositoryRoot: string;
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
  readonly places: readonly RepositoryPlace[];
  readonly unread: number;
}> {
  const reading = await readConversationCleanupReport(conversationCleanupReportPath());
  if (reading.status !== "read") return { places: [], unread: reading.status === "absent" ? 0 : 1 };
  const places: RepositoryPlace[] = [];
  for (const { removedAt, worktrees } of reading.report.removed)
    for (const closed of worktrees) {
      const directories = carriedDirectories(closed).filter(isClosedPlace);
      if (directories.length === 0 || (await standsStill(closed))) continue;
      const { repositoryRoot } = closed;
      const usedAt = Date.parse(removedAt);
      for (const worktree of directories)
        places.push({ worktree, worktrees: [worktree], usedAt, repositoryRoot });
    }
  return { places, unread: 0 };
}

/** What of a closed worktree's files can be made again. Nobody uses them where they are. */
export async function lookAtClosedPlace({
  worktree,
  repositoryRoot,
}: RepositoryPlace): Promise<PlaceLook> {
  // What a pass that was stopped had moved out is of no use to anyone.
  await rm(clearedCarriedOutput(), { recursive: true, force: true }).catch(() => undefined);
  const memory = await outputMarkMemory(repositoryRoot, worktree);
  return { usedAt: 0, marked: (await memory.covered()).map((path) => ({ worktree, path })) };
}
