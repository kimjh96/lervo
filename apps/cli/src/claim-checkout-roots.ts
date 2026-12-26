// Where a session without a launch record looks for its conversation (Lervo ADE coordination, "When
// Lervo cannot decide"): the checkout's roots, null in a directory of no Lervo project. Root
// resolution reads a Git failure as a main checkout, which keeps evidence local and loses nothing.
// A claim or a turn's check would read it as "no conversation" and pass unchecked, so here a linked
// worktree whose coordinates Git could not give is a failure (ADR-0981).
import { lstat, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { enclosingRepositoryRoot } from "./terminal-repository-root.js";
import {
  defaultTerminalRootsPorts,
  resolveTerminalRoots,
  type TerminalRoots,
} from "./terminal-roots.js";

const CHECKOUT_UNREADABLE = "checkout_unreadable";

function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Whether the checkout around `root` has its own Git directory elsewhere, as a linked worktree
 * does, and that directory still exists. A worktree whose Git directory was removed is no longer
 * one, so it has no conversation to find.
 */
async function hasLinkedGitDirectory(root: string): Promise<boolean> {
  for (let current = root; ; current = dirname(current)) {
    const marker = resolve(current, ".git");
    try {
      if (!(await lstat(marker)).isFile()) return false;
      const named = /^gitdir: (.+)$/mu.exec(await readFile(marker, "utf8"))?.[1];
      return named !== undefined && (await stat(resolve(current, named.trim()))).isDirectory();
    } catch (error) {
      if (!isAbsent(error)) throw error;
      // The marker is there and what it names is not: the worktree's Git directory was removed.
      if ((error as NodeJS.ErrnoException).path !== marker) return false;
    }
    if (dirname(current) === current) return false;
  }
}

/** The roots of the checkout at `workingDirectory`, or null when no Lervo project contains it. */
export async function claimCheckoutRoots(workingDirectory: string): Promise<TerminalRoots | null> {
  if ((await enclosingRepositoryRoot(workingDirectory)) === null) return null;
  return resolveTerminalRoots(workingDirectory, {
    ...defaultTerminalRootsPorts,
    gitCoordinates: async (root) => {
      const git = await defaultTerminalRootsPorts.gitCoordinates(root);
      if (git === null && (await hasLinkedGitDirectory(root)))
        throw Object.assign(new Error("Git did not answer for this linked worktree."), {
          code: CHECKOUT_UNREADABLE,
        });
      return git;
    },
    // Finding the conversation reads the checkout's records itself, so root resolution need not.
    workerCheckout: () => Promise.resolve(false),
  });
}
