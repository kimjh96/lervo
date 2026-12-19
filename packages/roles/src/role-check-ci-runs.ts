// ADR-0846: how a `tests` check is judged from the CI check runs the forge reports for a commit.
// A failed run decides at once; otherwise every run must have finished with an outcome that is not
// a failure, and anything else (no runs, a run still going, a cancelled run) is not known.
import type { RoleCheckEvidence, RoleCheckReading } from "./role-check-judgment.js";

/** One CI check run of a commit, as the forge reports it. */
export interface CommitCheckRun {
  readonly name: string;
  /** `queued`, `in_progress`, `completed`, and the like. */
  readonly status: string;
  /** Set once the run completed: `success`, `failure`, `skipped`, and the like. */
  readonly conclusion: string | null;
  readonly url: string;
}

export const CI_RUN_REASONS = {
  passed: "ci_passed",
  failed: "ci_failed",
  none: "ci_none",
  running: "ci_running",
  inconclusive: "ci_inconclusive",
} as const;

const PASSING = new Set(["success", "skipped", "neutral"]);
const FAILING = new Set(["failure", "timed_out"]);

const evidenceOf = (runs: readonly CommitCheckRun[]): RoleCheckEvidence[] =>
  runs.map((run) => ({ ref: run.url, said: `${run.name}: ${run.conclusion ?? run.status}` }));

export function readingOfCheckRuns(runs: readonly CommitCheckRun[]): RoleCheckReading {
  if (runs.length === 0) return { status: "unknown", reason: CI_RUN_REASONS.none, evidence: [] };
  const completed = (run: CommitCheckRun) => run.status === "completed";
  const failed = runs.filter((run) => completed(run) && FAILING.has(run.conclusion ?? ""));
  if (failed.length > 0)
    return { status: "failed", reason: CI_RUN_REASONS.failed, evidence: evidenceOf(failed) };
  const running = runs.filter((run) => !completed(run));
  if (running.length > 0)
    return { status: "unknown", reason: CI_RUN_REASONS.running, evidence: evidenceOf(running) };
  const other = runs.filter((run) => !PASSING.has(run.conclusion ?? ""));
  if (other.length > 0)
    return { status: "unknown", reason: CI_RUN_REASONS.inconclusive, evidence: evidenceOf(other) };
  return { status: "passed", reason: CI_RUN_REASONS.passed, evidence: evidenceOf(runs) };
}
