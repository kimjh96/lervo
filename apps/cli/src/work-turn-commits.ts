// What a turn committed, as the Git of its session's worktree says (ADR-0700). A read that cannot
// finish answers why, never "nothing committed": rule 2 must not send work up on a read it could not
// make (pli_16a8adf0).
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import type { TurnCommits, TurnCommitsUnread } from "./work-room-port-contract.js";
import { readFailureLine } from "./work-save-failures.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 2_000;
const REFLOG_ENTRIES = 64;
/** A HEAD reflog entry this worktree made by committing, never a merge or a pull. */
const OWN_COMMIT = /^commit(?: \((?:amend|initial)\))?: /u;

async function git(cwd: string, args: readonly string[]): Promise<string | null> {
  try {
    return (await execute("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS })).stdout;
  } catch {
    return null;
  }
}

/**
 * Whether this worktree made a commit since then that changes files; null when Git could not say:
 * its reflog could not be read, or a commit of its own could not be listed and none other changes
 * files.
 */
export async function committedFilesSince(
  worktree: string,
  sinceMs: number,
): Promise<boolean | null> {
  const format = "--format=%H%x09%gd%x09%gs";
  const reflog = ["reflog", "show", `-${REFLOG_ENTRIES}`, "--date=unix", format, "HEAD"];
  const read = await git(worktree, reflog);
  if (read === null) return null;
  let unlisted = false;
  for (const line of read.split("\n")) {
    const match = /^([a-f0-9]{40,64})\t.*@\{(\d+)\}\t(.*)$/u.exec(line);
    if (match === null || Number(match[2]) * 1000 < Math.floor(sinceMs / 1000) * 1000) continue;
    if (!OWN_COMMIT.test(match[3]!)) continue;
    const changed = await git(worktree, [
      "diff-tree",
      "--root",
      "--no-commit-id",
      "--name-only",
      "-r",
      match[1]!,
    ]);
    if (changed === null) unlisted = true;
    else if (changed.trim() !== "") return true;
  }
  return unlisted ? null : false;
}

/**
 * What the session's turn committed since `sinceMs`, when it began, or that nobody saw it begin.
 * `worktreeOf` finds the session's worktree:
 * null when it has none Lervo can name, and it throws when the lookup itself fails.
 */
export async function turnCommits(
  worktreeOf: (sessionId: string) => Promise<string | null>,
  sessionId: string,
  sinceMs: number | null,
): Promise<TurnCommits> {
  if (sinceMs === null) return { unknown: "start_unseen" };
  let worktree: string | null;
  try {
    worktree = await worktreeOf(sessionId);
  } catch (error) {
    return { unknown: "worktree_unreadable", error };
  }
  if (worktree === null) return { unknown: "no_worktree" };
  return (await committedFilesSince(worktree, sinceMs)) ?? { unknown: "git_unreadable" };
}

/** The resident log's line for a turn end whose commits could not be read, with what failed. */
export function turnCommitsUnknownLine({
  itemId,
  agentId,
  session,
  reason,
  error,
}: TurnCommitsUnread): string {
  const line = [
    `work_turn_commits_unknown reason=${reason}`,
    `item=${itemId ?? "none"}`,
    `agent=${agentId}`,
    `session=${session ?? "none"}`,
  ].join(" ");
  return error === undefined ? line : readFailureLine(line, error);
}
