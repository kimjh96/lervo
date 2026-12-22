// The checks of a pushed commit (ADR-0896), read from the forge that ran them. The port speaks of
// runs, outcomes, and reasons only; the adapter below is the one place that knows GitHub's answers.
import type { CheckRun } from "@lervo/repository-knowledge";

import { ghRunner, type Runner } from "./github-cli-runner.js";

/** Why the forge was not read. Each is safe to keep and show: none carries what the forge printed. */
const UNREAD = {
  forge_unsupported:
    "no remote is on a GitHub host `gh` knows; `gh auth login` adds a GitHub Enterprise host",
  forge_tool_missing: "`gh` is not installed; install it to read checks",
  forge_signed_out: "`gh` is not signed in; `gh auth login` signs it in",
  forge_refused: "GitHub refused the read; the signed-in account may not see this repository",
  forge_rate_limited: "GitHub's request limit is reached; the read is tried again later",
  forge_gone: "GitHub no longer keeps what was asked for",
  forge_rejected: "GitHub did not accept the request",
  forge_unanswered: "GitHub did not answer",
} as const;

export class CheckForgeError extends Error {
  constructor(readonly code: keyof typeof UNREAD) {
    super(`${code}: ${UNREAD[code]}`);
  }
}

/** The forge reads, replaceable in tests. Each rejects with a CheckForgeError when it is not read. */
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
  app: string | null;
  url: string | null;
}

/** One workflow run: the suite its checks are in, the workflow it ran, and its newest attempt. */
interface GitHubWorkflowRun {
  id: number;
  suite: number;
  workflow: number;
  attempt: number;
}

/** `gh`'s exit code for a command that needs a sign-in. */
const SIGN_IN_NEEDED = 4;
/** `gh` names a repository it cannot place on GitHub in words only. */
const NO_GITHUB_REMOTE =
  /no git remotes found|none of the git remotes configured .* known GitHub host/u;
const HTTP_STATUS = /\(HTTP (\d{3})\)/u;
/** GitHub answers a reached request limit with 403 as well as 429; only its words tell it apart. */
const RATE_LIMIT = /rate limit/iu;
/** What a refusing status means; another 4xx says only that the request was not accepted. */
const REFUSALS: Readonly<Record<number, CheckForgeError["code"]>> = {
  401: "forge_signed_out",
  403: "forge_refused",
  404: "forge_refused",
  410: "forge_gone",
  429: "forge_rate_limited",
};

/** `gh`'s own error can name hosts and credentials, so only what it means leaves the adapter. */
function unread(error: unknown): CheckForgeError {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown };
  const words = typeof stderr === "string" ? stderr : "";
  const status = Number(HTTP_STATUS.exec(words)?.[1] ?? 0);
  if (code === "ENOENT") return new CheckForgeError("forge_tool_missing");
  if (code === SIGN_IN_NEEDED) return new CheckForgeError("forge_signed_out");
  if (NO_GITHUB_REMOTE.test(words)) return new CheckForgeError("forge_unsupported");
  if (status === 403 && RATE_LIMIT.test(words)) return new CheckForgeError("forge_rate_limited");
  if (status >= 400 && status < 500)
    return new CheckForgeError(REFUSALS[status] ?? "forge_rejected");
  return new CheckForgeError("forge_unanswered");
}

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
    run(args).catch((error: unknown) => {
      throw unread(error);
    });
  const list = async <T>(path: string, each: string): Promise<T[]> =>
    lines(await ask(["api", `repos/{owner}/{repo}/${path}`, "--paginate", "--jq", each])).map(
      (line) => JSON.parse(line) as T,
    );
  /** The attempt each job ran in, for the workflow runs that had more than one. */
  const attempts = async (workflowRuns: readonly GitHubWorkflowRun[]) => {
    const attemptOf = new Map<number, number>();
    for (const { id, attempt } of workflowRuns)
      if (attempt > 1)
        for (const job of await list<{ id: number; attempt: number }>(
          `actions/runs/${id}/jobs?filter=all&per_page=100`,
          ".jobs[] | {id, attempt: .run_attempt}",
        ))
          attemptOf.set(job.id, job.attempt);
    return attemptOf;
  };
  // A runner prints whole paths; the repository's own path is what names the file here.
  const inRepository = (text: string | null) => text?.replace(RUNNER_CHECKOUT, "") ?? null;
  return {
    checks: async (commit) => {
      const runs = await list<GitHubRun>(
        `commits/${commit}/check-runs?filter=all&per_page=100`,
        ".check_runs[] | {id, name, status, conclusion, startedAt: .started_at, completedAt: .completed_at, suite: .check_suite.id, app: .app.slug, url: .details_url}",
      );
      // Only a failure asks which workflow and attempt its jobs belong to.
      const failing = new Set(
        runs
          .filter((each) => OUTCOMES[each.conclusion ?? ""] === "failed")
          .map(({ suite }) => suite),
      );
      const workflowRuns =
        failing.size === 0
          ? []
          : await list<GitHubWorkflowRun>(
              `actions/runs?head_sha=${commit}&per_page=100`,
              ".workflow_runs[] | {id, suite: .check_suite_id, workflow: .workflow_id, attempt: .run_attempt}",
            );
      const workflowOf = new Map(workflowRuns.map(({ suite, workflow }) => [suite, workflow]));
      const attemptOf = await attempts(workflowRuns.filter(({ suite }) => failing.has(suite)));
      return runs.map((each) => {
        const suite = each.suite ?? each.id;
        // A job runs its check; a check posted through the API links to the run it speaks for.
        const report = !JOB.test(each.url ?? "");
        const workflow = workflowOf.get(suite);
        // A new event runs a workflow in a new suite, and a posted check lands in any suite of its
        // app. A job of no known workflow is told from its namesakes by its suite, so it stands.
        const owner = report
          ? `app/${each.app ?? suite}`
          : workflow === undefined
            ? `suite/${suite}`
            : `workflow/${workflow}`;
        return {
          id: String(each.id),
          group: `${suite}/${attemptOf.get(each.id) ?? 1}`,
          check: `${owner}/${each.name}`,
          name: each.name,
          report,
          outcome: each.status === "completed" ? (OUTCOMES[each.conclusion ?? ""] ?? "none") : null,
          startedAt: each.startedAt,
          completedAt: each.completedAt,
        };
      });
    },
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
