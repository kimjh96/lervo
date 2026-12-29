# ADR-0802: Let a hold name its run and sweep ended runs instead of waiting on a runner

Status: `accepted`
Decision date: 2026-12-09
Amended by: [ADR-0828](0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md) (decision 3); [ADR-0899](0899-never-rerun-a-held-head-beside-its-other-verification.md) (decision 3: a sweep reruns nothing beside a run that verifies the head); [ADR-0971](0971-rerun-a-few-held-heads-at-a-time.md) (decision 3: the sweep reruns a few held heads at a time); [ADR-0997](0997-let-a-stale-run-of-a-passed-head-give-way.md) (decisions 3 and 7: a stale run of a passed head is cancelled, and its hold is swept at once); [ADR-1000](../merge-admission/1000-refuse-the-merge-of-a-held-head-with-a-commit-status.md) (decision 3: the sweep also corrects commit statuses); [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 3: the sweep leaves a held head that passed before to a landing)
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decisions 3, 4, and 6; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "A push to `main` holds the pull requests it can turn red"
Amended by: [ADR-0828](0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md), [ADR-0899](0899-never-rerun-a-held-head-beside-its-other-verification.md)
Related: [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), `pli_e92ae40e2650820f3412de76`

## Context

ADR-0786 holds the required check on each open head a push to `main` can turn red, and reruns that head's Code quality run on the new `main`. When the run was still going, or GitHub refused the rerun, a push dispatched a `wait` job. That job sat on a runner and polled the run every 60 seconds for up to 60 minutes, then reran it once it ended with a hold open. A verification job that found its tested base lacked a hold's `main` commit dispatched the same `wait` for its own run.

- **What it cost.** In the 12 hours to 2026-12-08 23:59Z, 61 `wait` jobs held runners for about 933 minutes. The account runs a limited number of jobs at once (ADR-0741), so release pull request runs queued behind waits that did nothing but poll. One push at 23:59Z queued eight.
- **What a wait was for.** It only had to notice that a run ended with a hold still open. That is a fact the next reader can find from the hold and the run, provided the hold says which run settles it.
- **Which run that is.** For a base-change run, Code quality is called by `code-quality-base-change.yml`, and its plan reads the base from that caller's event. Rerunning the newest `code-quality.yml` run would verify the old base again. Only the run that opened or reopened the hold knows its own id.
- **A cancel is no verdict.** ADR-0786, decision 4, gave every covered hold the run's verdict, `failure` for anything but `success`. A run cancelled before any job failed reaches the settle step as `failure`, because its verification job fails. On 2026-12-09 at 00:01:32Z a person cancelled 31 runs at once to free runners. One was run 48164090332, attempt 3, for #1583's approved head f748c3684. Its plan had passed and the rest were cancelled, and its settle step failed both holds of a head nothing had tested (`pli_1517b970`).
- **When an attempt starts.** Run 48156924365 was created at 20:43:00Z. Its rerun's `run_started_at` was 21:12:24Z, and the hold that rerun was asked for, check run 147818563453, started at 21:12:26Z. A rerun's start is set when it is asked for, so a hold opened for a rerun starts after that attempt does.

## Decision

1. **A hold names the run that settles it.** The hold's `output.text` holds the line `Run that verifies this head again: <run id>`. `hold` writes the run it asked to rerun, or left running. `settle` writes its own `GITHUB_RUN_ID` when it reopens a hold whose `main` commit the tested base lacks, so a base-change run is rerun as the base-change run. A hold `settle` reopens because a comparison failed says that nothing reruns it, and asks for a push or a manual run. A hold opened before this decision has no text; the sweep treats it as naming the newest Code quality `pull_request` run of its head, the run `hold` chose.
2. **Nothing waits on a runner for a run to end.** The `wait` job and its 60-minute poll are removed. `hold` no longer dispatches anything. A run whose verification job already started, or whose rerun GitHub refused, keeps its hold and is left to the sweep.
3. **A sweep reruns each run that ended with its hold open.** `ci-main-moved.mjs sweep` reads every open pull request into `main`. For each head it reads the holds and takes the newest open one by `started_at`:
   - no open hold: `settled`;
   - a hold that says nothing reruns it: `stays`, with a warning;
   - the named run is gone, is not a `pull_request` run of `code-quality.yml` or `code-quality-base-change.yml`, or is for another head: `no_run`, with a warning;
   - the run has not completed: `running`;
   - the run's pull request now has another head: `superseded`, never rerun (ADR-0786, decision 3, #1564);
   - the hold started at or after the run's latest attempt (`run_started_at`, else `created_at`): `rerun`. That attempt began before the hold, so its settle step may not have seen it;
   - otherwise `stays`, with a warning. The attempt began after the hold, which means it was the rerun asked for and its settle step left the hold open. Rerunning it again could loop.

   A refused rerun reads the run again. When it has completed, every open hold fails with a summary that asks for a push (`refused`); when it runs again elsewhere, that run settles the holds. A head whose calls fail is reported as `error`, and the sweep goes on to the next head.

   So each hold is rerun at most once by the sweep; the settle step that reruns again opens a new hold.

4. **Three things start a sweep, and none waits.**
   - The `hold` job sweeps every open head after it holds, using the list it already read.
   - A settle step that reopens a hold for its own run dispatches `code-quality-main-moved.yml` on `main`. Its run is still in its verification job then, so the sweep looks again.
   - A schedule every 15 minutes catches what no request reached. GitHub may start a schedule late or skip it, so it is a backstop only.

   A run in progress whose verification job has started ends within that job, which took about 2.5 minutes on 2026-12-08. The sweep looks at such runs again every 20 seconds for up to six rounds (two minutes) instead of leaving them to the next sweep. No other run is waited for. The sweep job runs one at a time in the `main-moved-sweep` concurrency group; GitHub keeps one more queued, and that one covers every request it replaced. The job has a 10-minute timeout, and its run fails when any head was `error`.

5. **A dispatch that fails only warns.** ADR-0786 failed the verification job when its settle step could not dispatch the `wait` after three tries. The reopened hold is newer than the job's own check run and names the run, so it blocks the merge and the next sweep reruns the run. Failing the job as well adds nothing. Every other call of `settle` still fails the step after three tries.
6. **Holding and sweeping stop at the release reserve** (ADR-0718), as holding and waiting did. A sweep costs one call for the open list, one per open head, and one or two per open hold. With 24 open pull requests a sweep makes about 30 calls, so the schedule spends about 120 calls an hour. Waits spent about one call a minute each while they ran.
7. **A run cancelled before its verdict keeps the holds open and names itself.** `ci-result.mjs` writes `cancelled=true` when a pull request run failed only because jobs were cancelled, with no job failed (the test of ADR-0783). It reads the run's own jobs for that, because `needs` reports the test matrix as one result that reads `cancelled` when one shard failed; a job list it cannot read counts as failed. The settle step then reads `cancelled` instead of the job's status. With or without a tested base, it completes no hold. It opens the newest open hold again, naming its own run and carrying the line `Opened again because a run was cancelled before its verdict.`. It dispatches no sweep, because whoever cancelled may want the runners free; the scheduled sweep or the next push's sweep reruns the run. A job past its `timeout-minutes` also ends cancelled, so a run that is cancelled again with such a hold newest reruns nothing. That hold says so and waits for a push or a manual run. The step reports `hold-open`, so a base-change caller publishes `held`, not a pass. A run with a job that failed before the cancel still settles every covered hold as `failure`.

## Consequences

- **Runner time follows work done, not time waited.** A push's hold job and a sweep job build nothing and end within minutes. The two minutes a sweep may look at a finishing run is the longest it holds a runner.
- **A held head can stay blocked up to one sweep longer.** A run that ends after the two-minute look, with no settle dispatch, is rerun by the next push's sweep or by the schedule. The schedule cannot be relied on, so in the worst case the pull request waits for the next push to `main`.
- **A hold that stays open asks for a push.** A hold an attempt after it left open is not rerun again. The warning on every sweep and the hold's own summary name it, and a push or a manual rerun of Code quality settles it.
- **Cancelling runs to free runners no longer fails approved heads.** The cancelled head stays blocked by its open hold, as it was by its failed check run, and is rerun once without anyone asking. A second cancel in a row leaves it for a person, who can tell a cancel from a timeout in the run's log.
- **Runs started before this decision still dispatch with `run_id`.** The input stays, optional and unread, so those dispatches start a sweep instead of failing on an unknown input.
- **A rerun still runs the head's full selection.** A `scripts/quality/` change on `main` selects every open head, and each rerun runs all six test shards (ADR-0774). In the same 12 hours that came to 61 reruns and about 1,968 runner-minutes. Rerunning only the checks the new `main` can turn red, as ADR-0725's units allow, is the next step of `pli_e92ae40e2650820f3412de76` and needs its own decision.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` checks the hold text and its parse, including the stays text and a legacy hold. It covers each sweep decision, including run 48156924365's attempt and hold times. It also covers a sweep that reruns an ended run, leaves settled and running heads alone, and looks again at a finishing run for six rounds at most. It covers a base-change run and refuses one from another workflow, a missing run, a legacy hold, and #1564's moved head. It covers an attempt newer than its hold, a refused rerun that fails the holds, a refused rerun already running elsewhere, a head it cannot read beside one it reruns, and a spent budget.
- `hold` writes its rerun's id into the hold after asking for the rerun, dispatches nothing, and sweeps every open head after holding. `settle` writes its own run id, dispatches a sweep on `main`, and only warns when that keeps failing.
- Run as the workflow runs it, the sweep process stops at the reserve after reading `rate_limit` alone, exits 0 on a readable head, and exits 1 on an unreadable one. The workflow test checks the push, the schedule, the optional input, the jobs, the sweep job's group, permissions, and timeout.
- For decision 7, `ci-main-moved.test.mjs` checks that a cancelled run, whatever its base covered, opens the newest open hold again with its run and the cancel line, completes none, and dispatches nothing. A second cancel after such a hold names no run, and a later verdict settles it. The settle process, run as the workflow runs it, reports `hold-open` for a cancelled run with and without a base. `ci-base-change-takeover.test.mjs` runs `ci-result.mjs` as a pull request run against a local API: jobs cancelled as in run 48164090332's attempt 3 give `cancelled=true`, and a failed shard that `needs` reports as a cancelled matrix, or a job list it cannot read, gives `cancelled=false`. `code-quality-workflow.test.mjs` gets `cancelled=false` for a push run, which settles no hold, and when a test job failed first. Each of five reverted conditions fails a test: no cancelled branch, no bound on its rerun, no `hold-open` for it, no `cancelled` output, and a `cancelled` that does not read the run's own jobs.
- Each of six reverted conditions fails a test: no second look at a finishing run, the hold-attempt comparison inverted, no superseded check, no run id in the hold, a failed dispatch that fails the job, and no exit code for an unread head.

## Rollout

The change takes effect for pushes to `main` after it merges. A `wait` job already running finishes under the old definition. Holds opened before it carry no text, and the sweep finds their run as `hold` did.
