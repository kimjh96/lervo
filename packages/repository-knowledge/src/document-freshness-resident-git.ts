import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);

/** Runs one Git command in `root`, with `input` on its standard input, and returns its output. */
export async function residentGit(root: string, args: string[], input?: string): Promise<string> {
  const running = execute("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    timeout: 60_000,
    windowsHide: true,
  });
  // A Git that ends before it read everything closes the pipe; its exit code says what failed.
  running.child.stdin?.on("error", () => undefined);
  running.child.stdin?.end(input ?? "");
  return (await running).stdout;
}

/** Runs one Git command whose path arguments name exactly those paths, never a pattern. */
export async function literalPathGit(root: string, args: string[]): Promise<string> {
  return residentGit(root, ["--literal-pathspecs", ...args]);
}

/** Which of `revisions` are commits this repository still holds. */
export async function existingCommits(
  root: string,
  revisions: readonly string[],
): Promise<Set<string>> {
  if (revisions.length === 0) return new Set();
  const lines = (
    await residentGit(
      root,
      ["cat-file", "--batch-check=%(objecttype)"],
      `${revisions.join("\n")}\n`,
    )
  ).split("\n");
  return new Set(revisions.filter((_, index) => lines[index] === "commit"));
}
