# ADR-0971: Rerun a few held heads at a time

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-0997](0997-let-a-stale-run-of-a-passed-head-give-way.md) (decision 2: the sweep also cancels a stale run of a head that passed before), [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decisions 2 and 3: a held head that passed before waits for a landing, and a landing is rerun first)
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decisions 2 and 3; [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), decision 3; [ADR-0828](0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md), decision 2 (a held base change asks for no rerun); [ADR-0899](0899-never-rerun-a-held-head-beside-its-other-verification.md), decisions 1 and 2; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), `pli_98740582404d483f985a614c`, `pli_730abadb1d1eb8dd629f6b0d`, `pli_3a7f8eab5434e416b459fec5`

## Context

A push to `main` held each open pull request head it could turn red and reran that head's Code quality at once. The account runs 20 Linux jobs at a time. A full run asks for about ten of them.

Measured on 2026-12-25 from 00:00Z to 15:40Z, over 1,651 runs and their 8,739 jobs:

- **The reruns came in groups.** 47 reruns used 1,731 of the 16,259 runner minutes. At least one was unfinished in 791 minutes of that time, more than two in 417 of them, and up to 12 at once.
- **A third of their time gave no lasting verdict.** 587 of the 1,731 minutes went to attempts that a later attempt of the same run replaced.
- **The queue delayed the holds.** 78 holds ended a median of 1.8 minutes after their push, 13.2 minutes at the 90th percentile, and 24.6 minutes at most. Waiting for a runner took 1.2, 12.3, and 23.9 minutes of that.
- **A late hold let a break in.** #2394 merged at 14:54:32Z and its hold ended at 15:17:09Z. #2404 merged between them on its older pass, and together they left a 151-line function on `main`, over the limit of 150.
- **Pull requests that could not merge were verified too.** #2046 waited for a person's verdict and reached its 26th attempt.

## Decision

1. **A hold asks for no rerun.** `hold` opens the required check on every head the push can turn red, as before, naming the head's Code quality run. An ended run gets the outcome `sweep`. `hold` no longer reads the head's other runs, since only a rerun needed them.
2. **The sweep alone reruns, two heads at once.** It reads every open head first. It then reruns heads while fewer than `HELD_RERUN_LIMIT` (2) of them have a held run past its first attempt that is queued or running. Two reruns take about the 20 jobs at their widest. The other heads get the outcome `waits` and keep their open holds, which use no runner.
3. **The head whose last attempt started longest ago goes first.** A head just rerun goes behind every other one, so each gets its turn. Two other orders starve a head. By the hold's age, heads whose reruns `main` keeps overtaking keep both places. By the number of attempts, a head that ran often waits behind every newer one: in a simulation with 10 held heads and a push every 12 minutes, one on attempt 26 got no rerun in 48 hours, and in this order it got one after 0.2 hours.
4. **A head is read again right before its rerun.** The sweep can wait up to 2 minutes for runs in their last job. If a push replaced the head in that time, a rerun would cancel the new head's run.
5. **A draft is not rerun.** GitHub merges no draft, so its hold stays open with the outcome `draft`. The next sweep after it is ready treats it as any other head. A pull request that waits for a person's verdict belongs in draft.
6. **A verdict makes room at once.** When the settle step completes a hold, it asks for a sweep, as it already did when it left one open. The sweep on every push and every 15 minutes covers a request that failed.
7. **Anyone can go ahead of the order.** The hold's summary says so: running the head's Code quality again verifies it now and settles its hold. This stays after ADR-1047. A head that repairs a red `main` merges on its own pass, and no landing opens while `main` is red, so a rerun by hand is its way past a hold.
8. **The delay of a hold is accepted.** A hold needs a runner, because GitHub starts nothing for a push without one, and `strict` and a merge queue stay ruled out (ADR-0786, Context). The delay is the queue's, so it falls with the queue. The main guard still catches a merge that lands before the hold.

## Consequences

- **A held pull request can wait longer for its rerun.** With many heads held, the last one waits for the ones before it. Several pushes in that time cost it one rerun instead of one each.
- **A red `main` still fails the heads that are rerun on it.** At most two at a time do so. No rule stops reruns while `main` is red, because the pull request that repairs `main` may itself be held.
- **Two sweeps at once can pass the limit.** The sweep after a push and a requested one run in different concurrency groups. Each can start up to two reruns before it sees the other's. The next sweep counts them all.
- **A run that a person reruns counts** while its head is held.
- **A sweep that reaches the release reserve while it reads reruns nothing.** Before, it reran the heads it had read by then. The next sweep starts over, and the reserve is there so that releases go first.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` pushes to `main` with three affected heads: all three are held before any rerun, and two are rerun. Sweeps of three heads cover the order, a head on attempt 26, the count of reruns already queued or running, a first run that does not count, a head someone else reran since the first reading, a draft, and a refused rerun whose place the next head takes.
- A head that a push replaced between the two readings is not rerun.
- The settle step asks for a sweep after a verdict, and a failed request leaves the verdict in place.
- On GitHub, from the runs of 2026-12-25 00:00Z to 15:40Z and the first eight hours after the merge, 17:47Z to 2026-12-26 01:50Z:

  | Reruns of pull request heads             | Before | After |
  | ---------------------------------------- | ------ | ----- |
  | Started by CI                            | 44     | 3     |
  | Of those, most unfinished at once        | 8      | 2     |
  | Of those, minutes with more than two     | 212    | 0     |
  | Started by hand, most unfinished at once | 1      | 9     |

- One rerun of the first period is not counted, because a later attempt overwrote its times. The 18 reruns by hand are `pli_3dea38be89d3f1aad81d62c0`.
- The queue as a whole did not get shorter. A job waited a median of 1.4 minutes for a runner before and 5.5 after, and 11.8 and 20.9 at the 90th percentile. A hold ended a median of 1.8 minutes after its push before and 5.3 after. The periods differ in length and load, so this does not say what the limit itself changed. That shortage stays with `pli_98740582404d483f985a614c`.
- **Runs a passed head needs before it merges** (`pli_b19ea2f684e7a345e8a4ec2e`). Read on 2026-12-28 at 02:56Z, for the last head of every pull request that passed Code quality before it merged or closed. The first row starts at 2026-12-24 12:00Z. The last row is not finished, and part of it ran under ADR-1047.

  | First pass before (UTC) | Merged | Closed | Open | Runs after the first pass: total, per merged head, most | Cancelled runs, counted apart | Overtaken passes: total, most on one head | Hours to the merge: median, 90th percentile, most |
  | ----------------------- | ------ | ------ | ---- | ------------------------------------------------------- | ----------------------------- | ----------------------------------------- | ------------------------------------------------- |
  | 2026-12-25 21:23        | 145    | 12     | 0    | 61, 0.42, 6                                             | 13                            | 53, 7                                     | 0.2, 2.2, 20.5                                    |
  | 2026-12-26 16:43        | 85     | 5      | 0    | 42, 0.49, 4                                             | 9                             | 63, 3                                     | 0.4, 12.0, 15.8                                   |
  | 2026-12-27 12:58        | 105    | 2      | 0    | 27, 0.26, 2                                             | 25                            | 54, 3                                     | 0.9, 11.4, 21.1                                   |
  | 2026-12-28 02:56        | 49     | 2      | 20   | 6, 0.12, 1                                              | 6                             | 29, 2                                     | 1.9, 8.8, 12.5                                    |

- What the table counts:
  - The runs, cancelled runs, overtaken passes, and hours are those of merged heads.
  - A run is one attempt that ended before the merge. Its own conclusion decides: a success, a failure, or a timeout counts, and a cancelled attempt does not, although its verification job ends as failed. Attempt 2 of the run of #2419 has no end or conclusion on GitHub, so it is unknown and the first row does not count it.
  - A passed attempt ends when its verification job ends. The run around it can end later, also after the merge.
  - A pass is overtaken when a hold is open between the end of the pass and the next attempt or the merge. The hold may have opened while the attempt still ran. Holds opened after the pass alone overtook 17, 49, 40, and 28 passes.
  - Attempts started by `workflow_dispatch` count. In the four rows, 11, 3, 6, and 3 of the merged heads passed only that way.
  - Eight pull requests merged in this time without an earlier pass of their last head among the runs read, and are left out: #1575, #2427, #2433, #2561, #2566, #2572, #2643, and #2673. The runs read were created on 2026-12-21 or later. Of these eight, the head of #1575 passed on 2026-12-09, before them, and merged on 2026-12-25.
- In the three finished periods, 354 heads passed: 335 merged, 19 closed, and none is still open. The merged heads needed at most 6 more runs. No head stayed held for good. This is what happened, not a limit the code keeps. Pull request #2417 at `8f5eee211` is in the first row: `main` overtook 4 of its 5 passes, and it merged after 4 more runs and 6.9 hours. The 20 open heads had their first pass less than 11 hours before the reading.
- The runs per merged head did not fall every time: 0.42, 0.49, 0.26. The median time to the merge grew. It also holds the wait for a review and for a runner, so the table does not say why.
- **Reruns by hand** (`pli_3dea38be89d3f1aad81d62c0`). In the day before ADR-1047 merged (2026-12-26 22:16Z to 2026-12-27 22:16Z), agents started 39 reruns, up to 7 unfinished at once, and the sweep started 49, up to 4 at once. Ten of the 49 started while two or three others were unfinished. In eight, the same sweep had just cancelled the stale runs of other heads (ADR-0997) and gave their places away; in two, a push had replaced the head of a running rerun. No case came from two sweeps at once. The 11 runs given up this way used a median of 0.8 more runner minutes, at most 5.9, so the limit held for the heads that counted. Together 8 were unfinished at once, and 69 of the 88 followed a pass. In the day after it, agents started 5, one at a time, and the sweep started 18, up to 2 at once. Only 4 of the 23 followed a pass, and all 4 were landings that a push held again. Decision 7 therefore stays as it is.
