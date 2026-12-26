import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);

const OUTPUT_BYTES = 16 * 1024 * 1024;
const DEADLINE_MILLISECONDS = 60_000;

/** The output of one read-only Git command, or null when Git could not answer it. */
export async function optionalGitRead(
  root: string,
  args: string[],
  input?: string,
): Promise<string | null> {
  try {
    const running = execute("git", ["-C", root, ...args], {
      maxBuffer: OUTPUT_BYTES,
      timeout: DEADLINE_MILLISECONDS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    // Git may exit before reading its input, for example outside a repository; a broken pipe
    // then fails only this probe, through the rejected result below.
    running.child.stdin?.on("error", () => undefined);
    running.child.stdin?.end(input ?? "");
    return (await running).stdout;
  } catch {
    return null;
  }
}
