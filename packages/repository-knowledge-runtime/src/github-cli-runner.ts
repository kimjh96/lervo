// The one `gh` boundary of this package: the knowledge store migration's forge and the GitHub
// evidence readers run `gh` through it. Its failures reject with `gh`'s own error and stderr.
import { execFile } from "node:child_process";

import { rememberedToolEnvironment } from "./tool-environment.js";

/** Runs `gh` with `args` and optional standard input, and resolves with its standard output. */
export type Runner = (args: string[], input?: string) => Promise<string>;

/** How long one `gh` run may take unless its caller names a shorter time. */
const GH_RUN_TIMEOUT_MS = 60_000;

/**
 * Runs `gh` with the owner's login-shell PATH: under the resident's service manager the minimal
 * PATH lacks Homebrew's `gh` (2026-11-22). A run that takes longer than `timeoutMs` is stopped and
 * rejects.
 */
export function ghRunner(
  root: string,
  executable: string,
  environment: () => Promise<NodeJS.ProcessEnv> = rememberedToolEnvironment(),
  timeoutMs: number = GH_RUN_TIMEOUT_MS,
): Runner {
  return async (args, input) => {
    const env = { ...(await environment()), GH_PROMPT_DISABLED: "1" };
    return new Promise((resolveRun, reject) => {
      // `gh` that exits 0 before reading all of its input, such as a body, acted on part of it at
      // most, so that run fails. A nonzero exit still rejects with its own stderr, which classifies
      // the failure, such as auth or a rate limit.
      let inputError: Error | null = null;
      const child = execFile(
        executable,
        args,
        {
          cwd: root,
          maxBuffer: 64 * 1024 * 1024,
          timeout: timeoutMs,
          env,
        },
        (error, stdout, stderr) => {
          // A failed `gh api graphql` still prints the data of the aliases that answered.
          if (error !== null) reject(Object.assign(error, { stderr, stdout }));
          else if (inputError !== null) reject(Object.assign(inputError, { stderr }));
          else resolveRun(stdout);
        },
      );
      child.stdin?.on("error", (error) => {
        inputError = error;
      });
      // Empty input is never written: `gh` may exit before even an empty write.
      if (input !== undefined) {
        if (input.length === 0) child.stdin?.end();
        else child.stdin?.end(input);
      }
    });
  };
}
