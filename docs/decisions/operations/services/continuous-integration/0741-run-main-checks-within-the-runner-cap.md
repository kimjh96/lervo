# ADR-0741: Run main checks within the runner cap

Status: `proposed`
Decision date: 2026-12-06
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 1), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 2)
Related: [ADR-0565](../0565-record-what-each-ci-test-file-reads-before-reusing-its-result.md), [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), pli_0acad109

## Context

A release waits for a green `main` head (ADR-0712, decision 2). On 2026-12-06 that head was slow to turn green, and the product owner named main CI the release bottleneck. The measurements below cover the Code quality push runs on `main` that day. The raw data is kept with the release records (`main-ci-2026-12-06`).

- **Wall time.** 69 runs: median 25.0 minutes, p90 51.9, maximum 58.7.
- **Where a run waits.** The slowest run, `71c3ec6e8` at 07:25Z, waited 5 minutes for its plan job and queued its four test shards for 18 to 24 minutes before they ran for 10 minutes each. Across the day, the p90 queue of a job was 9.2 minutes for test shards and 9.8 minutes for the verification job.
- **The cap.** The account runs at most 20 Linux jobs at once. From 07:15Z to 08:20Z, 19 to 21 jobs ran every five minutes. In that window, pull request Code quality runs used 844 job-minutes and `main` push runs used 633.
- **Why `main` costs so much.** Branch protection has no up-to-date rule, so a merged tree differs from the one its pull request verified, and a push finds no tests receipt to reuse. Every push ran all four shards: 2,481 test job-minutes over 71 runs.
- **Most of that work was already stale.** In 41 of those 71 runs, a newer push to `main` existed before the run's first test shard started. Those runs used 1,619 test job-minutes, 65% of the total. Since ADR-0725's merge window, a release takes `main`'s head, so a verdict on a commit that is no longer the head serves only the main guard.

Per-file reuse on `main` (ADR-0565) was weighed and rejected (Bora's review, pli_91bcefe9). Files with unwatched child processes, host reads, or Git in the repository always rerun, so it cannot go below about 61% of test time; it would save at most about 190 job-minutes of that window. It also needs ADR-0565's 14-day gate, which the shadow cannot fill while its history load is off (ADR-0718).

## Decision

### 1. A push that is no longer the head skips its tests

The test shards of a `main` push run start only if the push is still `main`'s head when the plan finishes. A push with a newer one above it ends after its plan and lint jobs with the outcome `superseded`, and its verification check reports that outcome instead of a pass. Lint, release metadata, and the commit convention still run for every push, because they are cheap and name a broken commit directly. A release preparation commit and the daily audit always run the full suite.

### 2. The guard judges a superseded merge only when the head fails

When a head's full run fails twice (ADR-0725, decision 2), the guard no longer needs every commit's own run. It finds the newest commit at or below the red head whose full run passed, then dispatches the full suite on the superseded commits between them, oldest first, and stops at the first failure. That commit is the red commit, and the existing revert rule applies to it unchanged: it reverts only a pull request merge whose parent passed. The parent of the commit it finds always has a full pass, either its own or one that step 2 dispatched, so the revert rule keeps its meaning.

- **Cost.** Only a red head costs these runs; a green head costs none.
- **Failure meaning.** If a dispatched run is cancelled or cannot start, the guard marks `main` red at the head with `selectFull` and `cause: unattributed`, and opens no revert.

### 3. Releases are unchanged

Admission still needs the exact head's full pass (ADR-0712, decision 2). The merge window keeps the head still while a release is brought up to date (ADR-0725, decision 3), so the head the release needs is never superseded during it.

## Consequences

- On 2026-12-06 this would have removed about 1,600 of 2,481 main test job-minutes, about 65%. In the 07:15Z to 08:20Z window it frees about 400 of the 633 job-minutes that `main` used, which brings demand under the 20-job cap there. That is an estimate from that day's queue, not a measurement.
- A red `main` takes longer to attribute: one full run per superseded commit, oldest first.
- A commit that was never fully tested on its own can be the parent of a revert only after step 2 ran it.

## Limits

- Pull request load stays. A burst of more than about five pull request runs at once still queues.
- The plan, lint, and release artifacts chain stays, so a head's tests still start about 8 minutes after its push.

## Verification

- Workflow tests: the test shards of a push skip when a newer `main` commit exists at plan time and run when it does not; a release preparation commit and a schedule run never skip; the verification check reports `superseded`.
- `main-guard.test.mjs`: a red head with two superseded commits below a passing one dispatches the oldest first and stops at the first failure; a cancelled dispatch marks red with `cause: unattributed` and no revert.
- After it ships, one day of `main` push runs is measured the same way. Done when the median and p90 wall time of head runs are reported and no release waits more than 20 minutes for a green head.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. The workflow and guard changes with their tests (Sena).
3. The measurement day, reported on pli_0acad109 (Sena).
