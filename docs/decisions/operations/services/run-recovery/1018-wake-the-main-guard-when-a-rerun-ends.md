# ADR-1018: Wake the main guard when a rerun ends

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 2; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Related: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 3, `pli_68faea9a`

## Context

GitHub starts no `workflow_run` when a run that the Actions token reran ends. So whoever reran a `main` check with that token also dispatched `main-guard.yml` at once, and that guard waited up to 45 minutes for the rerun to end.

The wait costs a runner while the rerun itself waits for one. When the queue is longer than 45 minutes, the guard ends with `main_guard_run_unfinished` and nobody judges the rerun until the next push check.

The probe of a superseded commit has the same gap, and ADR-0741 closed it another way: the probe's own last job dispatches the guard.

## Decision

1. **A rerun wakes the guard with its own last job.** `wake-guard` in `code-quality.yml` runs, whatever the outcome, for a probe and for a `main` push run whose `run_attempt` is above 1 and whose `triggering_actor` is `github-actions[bot]`. A rerun by a person starts a `workflow_run` itself, so the job skips there.
2. **Nobody else dispatches the guard for a rerun.** The guard and the tag step of `release-preparation.yml` only rerun.
3. **`wake-guard` does not wait for the shadow job.** No job may depend on the test reuse shadow. The guard can therefore start a few minutes before the run ends, and it waits for that end as before.

A rerun of failed jobs includes `wake-guard`: it needs the verification job, which fails when any job it checks failed.

## Consequences

- The guard no longer holds a runner while the rerun waits and tests.
- A rerun keeps the workflow file it started with. A `main` run from before this change has no such job, but the guard then runs that commit's own script, which still dispatches at once. The 45-minute limit stays for it.
- The tag step's rerun of a `main` run from before this change has neither. Its result is judged by the next `main` push check.
- A `wake-guard` job that GitHub refuses or that fails leaves the rerun unjudged until the next `main` push check. That is also the fallback for a probe.
- **Not proved yet:** no rerun on `main` has run this job. The first one is the proof, and `pli_68faea9a` stays open until then.

## Verification

- `scripts/quality/test/main-guard-search.test.mjs` checks the job's condition, needs, permission, and command.
- `scripts/quality/test/main-guard.test.mjs` checks that a guard that reruns a failure dispatches no workflow.
- `scripts/release/test/release-preparation-workflow.test.mjs` checks that the tag step only reruns.
