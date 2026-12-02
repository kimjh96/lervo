// A message too long for one delivery, as a file in its recipient's worktree (ADR-0698): under
// `.lervo/state/`, where every session of that worktree reads it and Git ignores it.
import { lstat, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import type { PendingSend } from "./room-send-types.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

const GIT_MS = 5_000;
/** The exit code with which `git check-ignore` says that it does not ignore a path. */
const NOT_IGNORED = 1;

/**
 * Whether a long message stands in a worktree. `unfit`: it can never stand there, so it is split.
 * `unsure`: the check or the write failed, so nothing is offered until it works.
 */
export type LongPlace = "placed" | "unfit" | "unsure";

/** Where a long message stands, relative to the worktree. */
export const longSendPath = (sendId: string): string => `.lervo/state/room-sends/${sendId}.md`;

/** Whether a directory of the path inside the worktree is anything but a directory. */
async function crossesLink(worktree: string): Promise<boolean> {
  for (const part of [".lervo", ".lervo/state", ".lervo/state/room-sends"]) {
    const status = await lstat(resolve(worktree, part)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (status !== null && !status.isDirectory()) return true;
  }
  return false;
}

/** Puts the message into the recipient's worktree, again when it is missing or differs. */
export async function placeLongSend(
  worktree: string,
  send: PendingSend,
  git: typeof runGit = runGit,
): Promise<LongPlace> {
  const relative = longSendPath(send.sendId);
  try {
    if (await crossesLink(worktree)) return "unfit";
    await git(worktree, ["check-ignore", "--quiet", "--", relative], { timeout: GIT_MS });
    const path = resolve(worktree, relative);
    const content = `${send.text}\n`;
    if ((await readFile(path, "utf8").catch(() => null)) !== content)
      await writePrivateTextFile(path, content);
    return "placed";
  } catch (error) {
    return error instanceof GitRunError && error.code === NOT_IGNORED ? "unfit" : "unsure";
  }
}

/** Removes a long message's file once it is due. */
export const removeLongSend = (path: string): Promise<void> => rm(path, { force: true });
