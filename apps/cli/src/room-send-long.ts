// A message too long for one delivery, as a file in its recipient's worktree (ADR-0698): under
// `.lervo/state/`, where every session of that worktree reads it and Git ignores it.
import { lstat, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import type { PendingSend } from "./room-send-types.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

const GIT_MS = 5_000;

/** Where a long message stands, relative to the worktree. */
export const longSendPath = (sendId: string): string => `.lervo/state/room-sends/${sendId}.md`;

/** Whether Git ignores `path` in `worktree`; false when Git cannot say. */
async function ignored(worktree: string, path: string): Promise<boolean> {
  try {
    await runGit(worktree, ["check-ignore", "--quiet", "--", path], { timeout: GIT_MS });
    return true;
  } catch (error) {
    if (error instanceof GitRunError) return false;
    throw error;
  }
}

/** Whether a directory of the path inside the worktree is anything but a directory. */
async function crossesLink(worktree: string): Promise<boolean> {
  for (const part of [".lervo", ".lervo/state", ".lervo/state/room-sends"]) {
    const status = await lstat(resolve(worktree, part)).catch(() => null);
    if (status !== null && !status.isDirectory()) return true;
  }
  return false;
}

/**
 * Makes sure the recipient's worktree holds the message, writing it again when it is missing or
 * differs. False when it cannot be put there safely, so the message has to be split.
 */
export async function placeLongSend(worktree: string, send: PendingSend): Promise<boolean> {
  const relative = longSendPath(send.sendId);
  try {
    if (!(await ignored(worktree, relative)) || (await crossesLink(worktree))) return false;
    const path = resolve(worktree, relative);
    const content = `${send.text}\n`;
    if ((await readFile(path, "utf8").catch(() => null)) === content) return true;
    await writePrivateTextFile(path, content);
    return true;
  } catch {
    return false;
  }
}

/** Removes a long message's file once it is due. */
export const removeLongSend = (path: string): Promise<void> => rm(path, { force: true });
