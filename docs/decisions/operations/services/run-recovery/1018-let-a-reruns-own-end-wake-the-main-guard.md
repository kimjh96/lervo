# ADR-1018: Let a rerun's own end wake the main guard

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 2; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Amended by: [ADR-1192](../merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md) (decision 1)
Related: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 3, `pli_68faea9a`

## Context

Whoever reran a `main` check with the Actions token also dispatched `main-guard.yml` at once, and that guard waited up to 45 minutes for the rerun to end. The reason given was that such a rerun ends without a `workflow_run`.

The run records say otherwise. From 2026-12-21T19:47Z to 2026-12-27, `github-actions[bot]` reran nine push runs on `main`. All nine started a `workflow_run` guard 1 to 3 seconds after they ended, and two of the nine had failed. Four of them:

| Rerun       | Ended (UTC)         | Guard it started |
| ----------- | ------------------- | ---------------- |
| 51688080040 | 2026-12-25 00:15:35 | 51692436638      |
| 51805201975 | 2026-12-25 17:36:41 | 51822979652      |
| 51976917755 | 2026-12-26 22:45:36 | 52020132820      |
| 51977027228 | 2026-12-26 23:26:03 | 52024702893      |

So the dispatched guard was a second one. It held a runner while the rerun itself waited for one, and it ended with `main_guard_run_unfinished` when the queue was longer than 45 minutes.

Two guards for one run also do harm. When `main` passes between them, the late one marks `main` red again for a failure that is already fixed.

## Decision

1. **Nobody dispatches the guard for a rerun of a `main` check.** The guard and the tag step of `release-preparation.yml` only rerun. The rerun's end starts the guard, as the first run's end did.
2. **`wake-guard` in `code-quality.yml` stays for probes only** (ADR-0741, decision 3). A probe runs on its own branch, and the guard's `workflow_run` takes only `main`.

A last job that wakes the guard for reruns too was built and rejected in review. It wakes the guard twice. And when that job alone fails, the guard reads a failed run, marks a passing `main` red, and opens a revert.

## Consequences

- No guard holds a runner while a rerun waits and tests, and one guard judges each rerun.
- The guard runs the finished commit's own script. For a commit from before this change, the guard's own rerun still dispatches a second guard, so the 45-minute limit stays for it.
- If GitHub does not send the event, the rerun stays unjudged until the next `main` push check.
- **Not proved yet:** no rerun on `main` has ended under this change. The first one is the proof, and `pli_68faea9a` stays open until then.

## Verification

- `scripts/quality/test/main-guard.test.mjs` checks that a guard that reruns a failure dispatches no workflow.
- `scripts/release/test/release-preparation-workflow.test.mjs` checks that the tag step only reruns.
- `scripts/quality/test/main-guard-search.test.mjs` checks that `wake-guard` runs only on a probe branch.
