// The Git boundary of document proposals at the commit gate, at Stop, and in `lervo knowledge
// proposal`: what a session's branch and index change, the bytes it staged or has in the working
// tree, and the commit that last changed a path. It only reads the checkout.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

function git(
  root: string,
  args: readonly string[],
  options: { okCodes?: readonly number[] } = {},
): Promise<{ stdout: Buffer; code: number }> {
  return new Promise((resolveRun, reject) => {
    execFile(
      "git",
      ["-C", root, ...args],
      {
        encoding: "buffer",
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
        if (code === 0 || options.okCodes?.includes(code)) resolveRun({ stdout, code });
        else reject(error ?? new Error(`git ${args[0]} failed`));
      },
    );
  });
}

/** The paths the index changes against HEAD; every path in a repository with no commit yet. */
export async function stagedPaths(root: string): Promise<string[]> {
  const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { okCodes: [1] });
  const args =
    head.code === 0
      ? ["diff", "--cached", "--name-only", "-z", "--no-renames"]
      : ["ls-files", "--cached", "-z"];
  return (await git(root, args)).stdout.toString("utf8").split("\0").filter(Boolean);
}

/** The bytes the index holds for `path`, or `null` when the index removes it. */
export async function stagedBytes(root: string, path: string): Promise<Buffer | null> {
  const entry = await git(root, ["ls-files", "--cached", "-z", "--", path]);
  if (entry.stdout.length === 0) return null;
  return (await git(root, ["show", `:${path}`])).stdout;
}

/** The working tree's bytes of `path`, or `null` when it is absent. */
export async function workingBytes(root: string, path: string): Promise<Buffer | null> {
  return readFile(resolve(root, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

/**
 * The paths the branch at HEAD changed since its merge base with `baseRef`: what its pull request
 * touches, committed in any form (`git add X && git commit`, `git commit -a`, `git commit X`).
 * None when HEAD is the base itself.
 */
export async function branchChangedPaths(root: string, baseRef: string): Promise<string[]> {
  if (baseRef === "HEAD") return [];
  const mergeBase = (await git(root, ["merge-base", "HEAD", baseRef])).stdout
    .toString("utf8")
    .trim();
  return (await git(root, ["diff", "--name-only", "-z", "--no-renames", mergeBase, "HEAD"])).stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

/** The commit on `ref` that last changed `path`, or `null` when none did. */
export async function lastCommitOf(
  root: string,
  path: string,
  ref = "HEAD",
): Promise<string | null> {
  const found = (await git(root, ["log", "-n", "1", "--format=%H", ref, "--", path])).stdout
    .toString("utf8")
    .trim();
  return /^[0-9a-f]{40}$/u.test(found) ? found : null;
}
