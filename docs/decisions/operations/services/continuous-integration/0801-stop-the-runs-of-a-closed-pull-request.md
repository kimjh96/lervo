# ADR-0801: Stop the runs of a closed pull request

Status: `proposed`
Decision date: 2026-12-09
Related: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), pli_9834d523

## Context

The account runs at most 20 Linux jobs at once (ADR-0741), and every Code quality pull request run asks for about ten of them. On 2026-12-08 the product owner measured the queue at 23:07Z: 6 runs ran and 40 queued, and 11 of the 40 belonged to branches with no open pull request. #1548, pushed at 22:23Z, waited 5 minutes for its ADE layout job and 14 minutes for one test shard, and three other shards had not started after 28 minutes.

Two causes kept those runs:

- **GitHub keeps a queued run after its pull request closes or merges.** Nothing cancels it, so it waits for a runner and then verifies a head that nothing will merge.
- **The ADR-0786 `wait` job reran a closed pull request's run.** It skipped only a run whose pull request had moved to another head, read from the run's `pull_requests`. GitHub lists only open pull requests there, so a closed pull request's run lists none, and the wait read an empty list as current. #1564 closed at 22:57:44Z, and the wait reran its run 48168761686 at 23:31:22Z because the run's hold was still open. ADR-0802 has since replaced `wait` with a sweep that reads only open pull requests, so that cause is gone.

## Decision

**A closed pull request cancels its branch's runs.** `pull-request-closed.yml` runs on `pull_request_target` `closed`, for a merge too, and `scripts/quality/ci-closed-pull-request.mjs` cancels every unfinished `pull_request` run of the head branch from the head repository, in every unfinished status GitHub reports. It keeps them when another open pull request uses the same branch. Runs of other events, such as `main` pushes, which ADR-0712 never cancels, and dispatched release runs, stay. `pull_request_target` runs `main`'s definition, also for a pull request that conflicts with `main`, where `pull_request` starts nothing. The job checks out `main`, never the pull request's code, and reads the branch only from the event file. A cancel GitHub refuses because the run already ended is a warning; a list it cannot read fails the job.

## Consequences

- A queued run of a closed or merged pull request no longer takes a runner from an open one, once the cancel job itself gets a runner. That job needs one runner for under a minute, and under a full queue it waits like any other job.
- A Code quality verification job runs under `always()`, so a cancelled run still runs it briefly and leaves a failed or cancelled `CI verification (lervo-ci-v1)` on a head that nothing merges.
- A held head whose pull request reopens is verified again by its reopen event's own run.

## Verification

- `scripts/quality/test/ci-closed-pull-request.test.mjs` replays #1564's branch: every unfinished run is cancelled once, never the job's own run, a branch another open pull request uses keeps its runs, a same-named branch of another repository is left alone, a refused cancel warns, and the release reserve stops it. It also pins the trigger, the permissions, a checkout without credentials, and the script's only input.
- Removing the head repository filter from the cancel fails a test.

## Rollout

Merging changes `.github/workflows/` and `scripts/quality/`, which ADR-0786 treats as shared inputs, so that push holds and reruns every open pull request once. Before the merge, the runs of branches without an open pull request were cancelled by hand on 2026-12-08: seven found at 23:28Z, and #1564's run after the wait reran it. All eight ended `cancelled`. Two runs from 2026-12-07, 47900436996 and 47900076293, list as queued with no jobs, and GitHub refuses both a cancel and a forced cancel for them. They hold no runner. With the sweep already on `main`, #1611 closed at 03:00:33Z on 2026-12-09 and left its run 48213994687 queued, which was cancelled by hand at 03:35Z: the first cause remains without this workflow.
