// The Git refs a merge check reads, shared by the release hold (`checkout-merge-hold.ts`) and the
// review hold (`checkout-merge-review.ts`): the remote's base, the head a merge names, and one
// check's own fetched refs, which it deletes when done.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";

const execute = promisify(execFile);

/** The remote whose base the signals read, as the release tooling pushes to it. */
export const REMOTE = "origin";

/**
 * Where one check fetches each merged pull request's head and merge ref for reading. Every check
 * takes its own namespace under it and deletes it when done: all worktrees of a clone share these
 * refs, so two agents' checks writing one name failed with "cannot lock ref" and refused as
 * unreadable, or read the other's pull request (pli_cd1c5b60).
 */
export const HEAD_REFS = "refs/lervo/merge-check";

export type MergeCall = Extract<TerminalKnowledgeCall, { kind: "action" }>;

export async function gitOutput(directory: string, args: string[]): Promise<string | null> {
  return execute("git", args, { cwd: directory, timeout: 1000 }).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
}

/** The base the signals read: the remote's default branch, or `main` when none is set. */
export async function remoteBase(directory: string): Promise<string> {
  const name = await gitOutput(directory, [
    "symbolic-ref",
    "--quiet",
    "--short",
    `refs/remotes/${REMOTE}/HEAD`,
  ]);
  return name?.startsWith(`${REMOTE}/`) ? name.slice(REMOTE.length + 1) : "main";
}

/**
 * The remote ref of the head a merge names: its pull request, its branch, or the current one. A
 * merge whose target the command does not tell, such as a GraphQL one, has no ref.
 */
export async function mergedHead(directory: string, merge: MergeCall): Promise<string | null> {
  if (merge.targetUnknown === true) return null;
  if (merge.pullRequest !== undefined) return `refs/pull/${merge.pullRequest}/head`;
  const branch = merge.branch ?? (await gitOutput(directory, ["symbolic-ref", "--short", "HEAD"]));
  if (branch === null || branch === "") return null;
  const valid = await gitOutput(directory, ["check-ref-format", "--branch", branch]);
  return valid === null ? null : `refs/heads/${valid}`;
}

/**
 * Fetches into the checkout within the deadline; false when the fetch fails or times out. Another
 * worktree's check that fetches the same base at the same moment holds its ref lock, so Git waits
 * up to a second for it (`core.filesRefLockTimeout`). When that fetch moved the ref first, Git
 * refuses with "cannot lock ref ... is at"; one retry within the deadline then reads it.
 */
export async function fetchRefs(
  directory: string,
  refspecs: string[],
  deadline: number,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failure = await execute(
      "git",
      ["-c", "core.filesRefLockTimeout=1000", "fetch", "--quiet", "--no-tags", REMOTE, ...refspecs],
      { cwd: directory, timeout: Math.max(1, Math.floor(deadline - performance.now())) },
    ).then(
      () => null,
      (error: { stderr?: string }) => error.stderr ?? "",
    );
    if (failure === null) return true;
    if (!/cannot lock ref/iu.test(failure) || performance.now() >= deadline) return false;
  }
  return false;
}

/** Deletes the refs one check fetched; a ref left behind is only an unread name. */
export async function deleteRefs(directory: string, refs: string): Promise<void> {
  const names = await gitOutput(directory, ["for-each-ref", "--format=%(refname)", refs]);
  for (const name of names?.split("\n").filter((line) => line !== "") ?? [])
    await gitOutput(directory, ["update-ref", "-d", name]);
}
