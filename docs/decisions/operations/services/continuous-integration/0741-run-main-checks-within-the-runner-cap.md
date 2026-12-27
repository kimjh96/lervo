# ADR-0741: Run main checks within the runner cap

Status: `accepted`
Decision date: 2026-12-06
Amended by: [ADR-0983](../main-test-place/0983-keep-one-main-run-testing-while-merges-continue.md) (decision 1), [ADR-1018](../run-recovery/1018-wake-the-main-guard-when-a-rerun-ends.md) (decision 3: a rerun wakes the guard too)
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decisions 1 and 2), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 2)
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

A light gate job runs after the release artifacts job and before the test shards. It reads `main`'s head with `git ls-remote`. A push that is no longer the head skips only when the head's own run checks at least as much. The head's first-parent change must select the full suite, so a head that changes only documentation never supersedes a code push. When this run needs the distribution checks, the head's tree must hold no `.changes/*.yaml`, because pending release intent skips them. A skipped commit is then tested by that head or, under the same rule, by a later one. When it skips, the test shards and the distribution checks skip on the gate's output, so they never start, and the gate's cancel job cancels the run with one API request. The cancel job cancels only after lint passed, so a lint failure stays a failed run: on 2026-12-06 lint ended 1 to 6 minutes after the build in each of the six `main` runs read, so a cancel at the gate would have cut it off. Every verification step up to the superseded mark runs with `always()`, so a late cancel still records the status. A read that fails runs the tests. Only the cancel job gets `actions: write`; the gate and every other job keep `actions: read`. That is about 40 requests a day at 2026-12-06's volume. A search adds one dispatch per probe run and one per guard wake-up, and only on a red head. The 15-minute schedule adds about 96 short guard runs a day, each one Git read of the marker that exits at once when no search is pending. Both stay inside ADR-0718's budget. Lint, release metadata, and the commit convention have run by then for every push, because they are cheap and name a broken commit directly. A release preparation commit, a dispatched run, and the daily audit never skip.

On 2026-12-06 a gate that read only the head would have skipped 40 of 69 runs and 1,580 of 2,481 test job-minutes (64%). Deciding at the end of the plan instead would have skipped only 20 runs and 773 job-minutes (31%), because the plan ends long before the shards are queued. The rule above skips fewer, so these are upper bounds.

### 2. A superseded run is no verdict

ADR-0712 cancels no `main` push run for any other reason, so a cancelled push run on `main` means superseded, and its CI receipt says `superseded`. Every reader treats it as no verdict:

- **The guard** neither reruns it, marks `main` red for it, nor clears a red mark with it. Today it reads only `failure` and `timed_out` as failures, so it must also stop reading `cancelled` as a pass.
- **The revert rule's `parentPassed`** counts a parent as passed only by a successful push run or a successful dispatched full run on that commit (decision 3). A superseded run is neither.
- **Release preparation** starts a candidate only after a successful push run, as today. It starts nothing after a run whose receipt says `superseded`, not even ADR-0725's tag-only step: the next head's run tags a merged release.
- **Release admission** already refuses a run whose conclusion is not `success`. It names a cancelled run whose receipt says `superseded` with `release_tests_superseded`. It does not take `--full`, which would also require the distribution checks that a push with pending release intent skips. With the merge window, a release admits `main`'s head, which a gate never supersedes.

### 3. The guard finds a red merge only when the head fails

When a head's full run fails twice (ADR-0725, decision 2), the guard finds the newest first-parent commit below it with a full pass, and records the superseded first-parent commits between them in the `refs/lervo/main-red` marker as `pending`, oldest first. It then pushes `lervo/main-guard/probe-<sha12>` at the oldest one and dispatches Code quality on that branch, so the run's `expected_sha` is the branch's head, as for a revert branch. A dispatch on `main` would test `main`'s head and stop with `ci_revision_mismatch`. The probe branch is deleted when its run ends.

- **Waking.** A run started with the Actions token, as the guard's dispatch is, starts no `workflow_run` when it ends, and the probe run's commit may lack any job that wakes the guard: a commit from before this change, or one whose own change broke `code-quality.yml`, which is what the search looks for. So the guard does not rely on the probed commit. Each `pending` entry records the probe's `run_id` and dispatch time. Every guard run, on each `main` push check as today and on a new 15-minute `schedule`, reads the head entry's run. The job's `if` admits `schedule`, and a run that carries no checked run, a schedule or a wake-up, takes a separate path that only continues `pending`: it reruns nothing, marks nothing, and clears nothing, and exits at once when `pending` is empty. A scheduled run first reads `refs/lervo/main-red` with `git ls-remote` and, when Git answers that the ref is not there, ends before the checkout and the Node setup; a failed read runs the guard as if the marker were there. On the head entry's run, a finished run continues the search, and a run that has not finished within 90 minutes of its dispatch, or cannot be read, ends the search with `cause: unattributed` and no revert. A probe run that has not finished then is cancelled with one API request, best effort: a request that fails leaves the search ended. The probe run's last job, where its commit has one, also dispatches `main-guard.yml` with its own `run_id` and `if: always()`, only to continue sooner. Only that job gets `actions: write`.
- **One guard continues.** Several guards can see the same probe end: the wake-up dispatch, a `main` push check, and the schedule. A guard claims the next step with a leased marker write before it dispatches anything: it records the next entry, or the second probe of the same entry, as dispatched with a new dispatch time and an empty `run_id`, together with any failure it counted, and only the guard whose write wins dispatches. A second leased write then fills the entry's `run_id`. A guard that loses either write does nothing. An entry whose `run_id` was never filled ends through the 90-minute limit, counted from its dispatch time.
- **Accepting a probe run.** `awaitGuardedRun` accepts today only a push run on `main`. It also accepts a `workflow_dispatch` run on `lervo/main-guard/probe-*` whose `head_sha` is the head `pending` commit; any other dispatched run, branch, or commit reads as none.
- **A pass** counts as that commit's full pass for `parentPassed`, removes it from `pending`, and dispatches the next one.
- **A first failure** of a test shard starts a second probe, a new dispatch rather than a rerun. The marker records each counted failure with its run's `run_id` and `run_attempt`, and only a failure of a different probe run counts as the second; a guard that reads the already counted run again does nothing. A second failure makes that commit the red commit. Whether its own selection missed a failing file is read on that commit's workspace, in a worktree of its own, since the guard's checkout is the head and its units may have changed since. A failure outside the test shards, such as the plan, names no commit: the search stops with `cause: unattributed`.
- **The revert.** The marker exists by then, and `mark()` today opens a revert only when no marker exists. For a commit that the search names, only that one condition is lifted, and only when its parent has a full pass, its own or one found here. Every other condition stays: a merge that brings a release preparation is only marked and commented on, a release metadata failure opens no revert, and a commit that is not a pull request merge is not reverted. Otherwise only the marker moves to the named commit.
- **Failure meaning.** A dispatched run that is cancelled or cannot start marks `main` red at the head with `selectFull` and `cause: unattributed`, and opens no revert. A marker that cannot be written refuses as today. Two guards that claim the same step in the same second write the same marker commit, and Git reports the second push as up to date without checking its lease; that push counts as a lost lease, unless its lease named that very commit, which is an unchanged rewrite.
- **No release.** A probe run passes `expected_sha`, as a release preparation dispatch does, so the release matrix job skips any run on a `lervo/main-guard/probe-*` branch.
- **Cost.** Only a red head costs these runs; a green head costs none. While no marker exists, the 15-minute schedule costs one short job that runs `git ls-remote` and nothing else.

## Consequences

- With the gate before the shards, 2026-12-06 would have used about 1,580 fewer test job-minutes. In the 07:15Z to 08:20Z window it frees about 304 job-minutes. That window's demand was about 1,670 job-minutes against a cap of about 1,300, so it would still have queued, by much less. These are estimates from that day's jobs, not measurements.
- A red `main` takes longer to attribute: up to two full runs per superseded commit, one at a time.

## Limits

- Pull request load stays. A burst of more than about five pull request runs at once still queues.
- The plan, lint, and release artifacts chain stays, so a head's tests still start about 8 minutes after its push.

## Verification

- `ci-supersede-gate.test.mjs`, on a real Git history: a code push runs its tests when the newer head, or a merge head, changes only documentation; it skips for a newer code head; it runs the distribution checks when that head carries `.changes/*.yaml` and the run needed them; any failed read, a malformed head, a release preparation commit, and a list of 2,048 commits run the tests; the gate script exits 0 without an output when it fails.
- Workflow tests: the gate runs only for full coverage; the cancel runs only after lint passed; every verification step up to the superseded step has `always()`; a release preparation commit, a dispatched run, and a schedule run never skip; the receipt says `superseded`, a plan or lint failure is judged before it, and a cancel request that failed leaves the run failed.
- For a superseded push run: `parentPassed` is false; release admission refuses with `release_tests_superseded`; the guard neither reruns, marks, nor clears.
- `main-guard.test.mjs`: a dispatched run's pass counts as the parent's pass; a first dispatched failure is dispatched again and a pass moves to the next commit; the `pending` list carries across two guard runs; a cancelled dispatch, or a dispatch whose plan fails, marks red with `cause: unattributed` and no revert; a probe dispatch's `expected_sha` equals its branch head; with a head marker and `pending`, a commit C that fails twice with a passing parent gets a revert pull request.
- `ci-release-admission.test.mjs`: a `main` push with pending intent, skipped distribution, and passing shards is `ready`; a cancelled run whose receipt says `superseded` is refused with `release_tests_superseded`.
- Workflow tests: besides the jobs that had it before (the release matrix and the native runtime quarantine), only the gate's cancel job and the probe run's guard dispatch job have `actions: write`; a `superseded` run starts no release preparation job; on a `lervo/main-guard/probe-*` branch the guard dispatch job runs whatever the run's outcome, and on any other ref it does not run.
- `main-guard.test.mjs`: when the search names a merge that brings a release preparation, only the marker moves and no revert pull request opens.
- `main-guard.test.mjs`: a probe of a commit without the wake-up job continues at the next guard run; a probe not finished 90 minutes after its dispatch ends the search with `cause: unattributed` and no revert.
- `main-guard.test.mjs`: a run without `RUN_ID` and no `pending` does nothing; with `pending` it continues only the head entry and reruns, marks, and clears nothing; two guards that read the same marker and the same finished probe dispatch once, count a first failure once, and start one second probe; a guard that reads the counted failure's `run_id` and `run_attempt` again after the claim, before the second probe starts, names no commit and opens no revert; a first probe that took 80 minutes and a second probe dispatched 30 minutes ago is not yet `unattributed`.
- Workflow tests: a `schedule` event reaches the guard job; on a schedule the checkout, the Node setup, and the guard run only when `git ls-remote` does not answer that the marker is absent, and on any other event they always run.
- `main-guard-search.test.mjs`: a named merge's `cause` is read on its own workspace when the head has changed which units its selection covers; a probe past the 90-minute limit is cancelled once, and the search still ends `unattributed` when the cancel request fails; a probe that ended is not cancelled.
- `main-guard-dispatch` tests: a `workflow_dispatch` run on a probe branch at the head `pending` commit is accepted; one on another branch or at another commit reads as none.
- Before enforcing, two probe runs are dispatched by hand: one on a commit with the wake-up job and one on a commit from before this change. Their run numbers and the guard runs that continued each are recorded on pli_0acad109.
- After it ships, one day of `main` push runs is measured the same way. Done when the median and p90 wall time of head runs are reported and no release waits more than 20 minutes for a green head.

## Rollout

1. This ADR, reviewed by Bora (Sena).
2. The workflow and guard changes with their tests (Sena), in two pull requests: first the guard's search and its reading of a superseded run (decisions 2 and 3), then the gate, the `superseded` receipt, and the release readers (decisions 1 and 2). The search runs on `main` before any gate supersedes a run.
3. The measurement day, reported on pli_0acad109 (Sena).
