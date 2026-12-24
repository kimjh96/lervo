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
