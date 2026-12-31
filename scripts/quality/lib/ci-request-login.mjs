// What a request to CI from an agent's checkout needs of this computer: Git, the login of `gh`, and a
// folder for the result (ADR-1142).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { githubApi, retryTransient } from "./ci-github-rest.mjs";

const OUTPUT_BYTES = 256 * 1024 * 1024;

/** Git in the checkout at `root`, as `readChange` asks it. */
export const checkoutGit =
  (root) =>
  (args, { env = {}, ...options } = {}) =>
    execFileSync("git", args, {
      cwd: root,
      maxBuffer: OUTPUT_BYTES,
      env: { ...process.env, ...env },
      ...options,
    });

/**
 * Calls `ask` with the repository, its API, and `download`, which puts an artifact of a run in a folder
 * and answers that folder. The folder is gone once `ask` has ended.
 */
export async function withCiLogin(root, ask) {
  const gh = (...args) =>
    execFileSync("gh", args, { cwd: root, encoding: "utf8", maxBuffer: OUTPUT_BYTES }).trim();
  const repository = gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
  const directory = mkdtempSync(join(tmpdir(), "lervo-ci-request-"));
  try {
    return await ask({
      repository,
      api: retryTransient(githubApi({ token: gh("auth", "token") })),
      download: (runId, artifact) => {
        gh("run", "download", String(runId), "-R", repository, "-n", artifact, "-D", directory);
        return directory;
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
