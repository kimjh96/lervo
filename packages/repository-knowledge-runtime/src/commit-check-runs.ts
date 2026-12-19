// ADR-0846: the CI check runs GitHub reports for one commit, read through `gh`. Only the latest run
// of each check name is reported, so a run done again replaces the one before it.
import type { CommitCheckRun } from "@lervo/roles";

import { ghRunner, type Runner } from "./github-cli-runner.js";

/** Every check run of the commit; it rejects with `gh`'s own error when GitHub cannot be read. */
export type CommitCheckRunsReader = (commit: string) => Promise<CommitCheckRun[]>;

const FULL_COMMIT = /^[0-9a-f]{40}$/u;

/** The `gh` adapter: the repository is the one `gh` resolves from the checkout at `root`. */
export function ghCommitCheckRuns(
  root: string,
  timeoutMs: number,
  run: Runner = ghRunner(root, "gh", undefined, timeoutMs),
): CommitCheckRunsReader {
  return async (commit) => {
    if (!FULL_COMMIT.test(commit)) throw new Error(`Not a full commit ID: ${commit}`);
    const output = await run([
      "api",
      `repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=100`,
      "--paginate",
      "--jq",
      ".check_runs[] | {name, status, conclusion, url: .html_url}",
    ]);
    return output
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as CommitCheckRun);
  };
}
