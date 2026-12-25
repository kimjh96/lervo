// The forge read of a day's workflow runs and their jobs (ADR-0785, ADR-0962). The port speaks of
// runs and jobs; the adapter below asks GitHub through `gh`. A listing is whole or it fails: GitHub
// lists at most 1,000 runs of one query and counts the rest without a word, so a window it counts
// more in is read in halves.
import { CheckForgeError, listFromForge } from "./check-forge-error.js";
import { ghRunner, type Runner } from "./github-cli-runner.js";

/** One job of a workflow run, as the forge reports it. */
export interface OwnerRuleCiJob {
  id: number;
  name: string;
  conclusion: string | null;
  completedAt: string | null;
}

/** One workflow run; a rerun keeps its ID and raises `attempt`. */
export interface OwnerRuleCiRun {
  id: number;
  attempt: number;
  completed: boolean;
}

/** The forge reads, replaceable in tests. Each rejects with a CheckForgeError when it is not read. */
export interface OwnerRuleCiForge {
  /** Every run of the workflow file created on the UTC day. */
  runs(workflowFile: string, day: string): Promise<OwnerRuleCiRun[]>;
  /** Every job of the run, of every attempt. */
  jobs(runId: number): Promise<OwnerRuleCiJob[]>;
}

/** The most runs GitHub lists for one query, whatever it counts. */
const LISTED_RUNS_MAXIMUM = 1000;
const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

/** A moment as GitHub's `created` range takes it: whole seconds, UTC. */
const second = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");

/** The `gh` adapter: the repository is the one `gh` resolves from the checkout. */
export function ghOwnerRuleCiForge(
  root: string,
  run: Runner = ghRunner(root, "gh"),
): OwnerRuleCiForge {
  /** The runs created from `from` to `to`, both whole seconds and both included. */
  const window = async (file: string, from: number, to: number): Promise<OwnerRuleCiRun[]> => {
    const pages = await listFromForge<{ total: number; runs: OwnerRuleCiRun[] }>(
      run,
      `actions/workflows/${encodeURIComponent(file)}/runs?created=${second(from)}..${second(to)}&per_page=100`,
      '{total: .total_count, runs: [.workflow_runs[] | {id, attempt: .run_attempt, completed: (.status == "completed")}]}',
    );
    const total = Math.max(0, ...pages.map((page) => page.total));
    if (total > LISTED_RUNS_MAXIMUM && from < to) {
      const middle = from + Math.floor((to - from) / SECOND_MS / 2) * SECOND_MS;
      return [
        ...(await window(file, from, middle)),
        ...(await window(file, middle + SECOND_MS, to)),
      ];
    }
    const runs = new Map(pages.flatMap((page) => page.runs).map((each) => [each.id, each]));
    if (pages.length === 0 || runs.size < total) throw new CheckForgeError("forge_incomplete");
    return [...runs.values()];
  };
  return {
    runs: (workflowFile, day) => {
      const from = Date.parse(`${day}T00:00:00.000Z`);
      return window(workflowFile, from, from + DAY_MS - SECOND_MS);
    },
    jobs: (runId) =>
      listFromForge<OwnerRuleCiJob>(
        run,
        `actions/runs/${runId}/jobs?filter=all&per_page=100`,
        ".jobs[] | {id, name, conclusion, completedAt: .completed_at}",
      ),
  };
}
