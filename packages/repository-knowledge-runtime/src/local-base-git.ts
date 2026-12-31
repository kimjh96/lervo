// Git as the local base alignment runs it (ADR-0704): bounded, never prompting, and with one error
// that keeps the exit code.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Lervo's own Git work never runs the owner's hooks or signing. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false"];
export const GIT_TIMEOUT_MS = 120_000;
const GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

export class LocalBaseGitError extends Error {
  constructor(
    readonly exitCode: number | null,
    options?: ErrorOptions,
    /** Git was stopped because it wrote more than this module reads. */
    readonly overflowed = false,
  ) {
    super("Keeping the base branch at its remote copy failed in Git.", options);
    this.name = "LocalBaseGitError";
  }
}

export interface LocalBaseGitOptions {
  env?: NodeJS.ProcessEnv;
  /** How long Git may run before it is stopped; `GIT_TIMEOUT_MS` without one. */
  limitMs?: number;
  /** What Git reads on its standard input. */
  input?: string;
  /** How the output is read; `latin1` keeps one character for each byte. */
  encoding?: "utf8" | "latin1";
}

export async function localBaseGit(
  root: string,
  args: readonly string[],
  { env, limitMs = GIT_TIMEOUT_MS, input, encoding = "utf8" }: LocalBaseGitOptions = {},
): Promise<string> {
  try {
    // ADR-0602: the limit is an abort signal, not a global timer, so an idle owner's cycle tail
    // arms no timer while Git runs.
    const running = execute("git", ["-C", root, ...QUIET, ...args], {
      encoding,
      maxBuffer: GIT_OUTPUT_BYTES,
      signal: AbortSignal.timeout(limitMs),
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
    });
    if (input !== undefined) {
      // Git that stops before it read everything closes the pipe; its exit code says why.
      running.child.stdin?.on("error", () => undefined);
      running.child.stdin?.end(input);
    }
    return (await running).stdout;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new LocalBaseGitError(
      typeof code === "number" ? code : null,
      { cause: error },
      code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    );
  }
}
