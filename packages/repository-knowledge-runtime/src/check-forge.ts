// The checks of a pushed commit (ADR-0896), read from the forge that ran them. The port speaks of
// runs, outcomes, and reasons only; the adapter below is the one place that knows GitHub's answers.
import type { CheckRun } from "@lervo/repository-knowledge";

import { ghRunner, type Runner } from "./github-cli-runner.js";

/**
 * The forge reads, replaceable in tests. Each rejects when the forge cannot be read, with a message
 * that is safe to keep and show.
 */
export interface CheckForge {
  /** Every run of every check on the commit, reruns too. */
  checks(commit: string): Promise<CheckRun[]>;
  /** What a failed run said is wrong, in lines; null when it said nothing. */
  reason(runId: string): Promise<string | null>;
}

/** GitHub's conclusions; one not named here judged nothing. */
const OUTCOMES: Readonly<Record<string, CheckRun["outcome"]>> = {
  success: "passed",
  failure: "failed",
  timed_out: "failed",
  cancelled: "cancelled",
};
const JOB = /\/job\/(\d+)$/u;
// The runner writes a command's group, its output, and then the error that ended the step.
const GROUP_END = "##[endgroup]";
const ERROR = "##[error]";
// A job log carries the terminal colours its tools wrote.
const COLOUR = /\u001b\[[0-9;]*[A-Za-z]/gu;
const LOG_TIME = /^\uFEFF?\d{4}-\d\d-\d\dT\S+Z ?/u;

interface GitHubRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  suite: number | null;
  url: string | null;
}

/** `gh`'s own error can name hosts and credentials, so it never leaves the adapter. */
const UNREAD = "GitHub did not answer; `gh auth status` says whether gh can read it";
/** Where a runner checks the repository out: `…/work/<repository>/<repository>/`. */
const RUNNER_CHECKOUT = /\/[^\s:"'()]*\/_?work\/([^/\s]+)\/\1\//gu;

/** The output of the step that failed: what follows the last group before the first error. */
export function failedStepOutput(log: string): string | null {
  const lines = log
    .split("\n")
    .map((line) => line.replace(/\r$/u, "").replace(LOG_TIME, "").replace(COLOUR, ""));
  const error = lines.findIndex((line) => line.startsWith(ERROR));
  if (error === -1) return null;
  const start = lines.slice(0, error).findLastIndex((line) => line.startsWith(GROUP_END));
  return [...lines.slice(start + 1, error), lines[error]!.slice(ERROR.length)].join("\n");
}

/** The `gh` adapter: the repository is the one `gh` resolves from the checkout. */
export function ghCheckForge(root: string, run: Runner = ghRunner(root, "gh")): CheckForge {
  const lines = (text: string) => text.split("\n").filter((line) => line !== "");
  const ask = (args: string[]) =>
    run(args).catch(() => {
      throw new Error(UNREAD);
    });
  // A runner prints whole paths; the repository's own path is what names the file here.
  const inRepository = (text: string | null) => text?.replace(RUNNER_CHECKOUT, "") ?? null;
  return {
    checks: async (commit) =>
      lines(
        await ask([
          "api",
          `repos/{owner}/{repo}/commits/${commit}/check-runs?filter=all&per_page=100`,
          "--paginate",
          "--jq",
          ".check_runs[] | {id, name, status, conclusion, startedAt: .started_at, completedAt: .completed_at, suite: .check_suite.id, url: .details_url}",
        ]),
      ).map((line) => {
        const each = JSON.parse(line) as GitHubRun;
        return {
          id: String(each.id),
          group: String(each.suite ?? each.id),
          name: each.name,
          // A job runs its check; a check posted through the API links to the run it speaks for.
          report: !JOB.test(each.url ?? ""),
          outcome: each.status === "completed" ? (OUTCOMES[each.conclusion ?? ""] ?? "none") : null,
          startedAt: each.startedAt,
          completedAt: each.completedAt,
        };
      }),
    reason: async (runId) => {
      const path = `repos/{owner}/{repo}/check-runs/${runId}`;
      // A check points at a file it judged; the runner's own notices point at `.github`.
      const annotations = lines(
        await ask([
          "api",
          `${path}/annotations?per_page=100`,
          "--paginate",
          "--jq",
          '.[] | select(.annotation_level == "failure" and .path != ".github") | "\\(.path):\\(.start_line) \\(.message | gsub("\\\\s+"; " "))"',
        ]),
      );
      if (annotations.length > 0) return inRepository(annotations.join("\n"));
      const said = JSON.parse(
        await ask(["api", path, "--jq", "{summary: .output.summary, url: .details_url}"]),
      ) as { summary: string | null; url: string | null };
      if ((said.summary ?? "").trim() !== "") return inRepository(said.summary);
      const job = JOB.exec(said.url ?? "")?.[1];
      if (job === undefined) return null;
      return inRepository(
        failedStepOutput(
          await ask([
            "api",
            "--allow-escape-sequences",
            `repos/{owner}/{repo}/actions/jobs/${job}/logs`,
          ]),
        ),
      );
    },
  };
}
