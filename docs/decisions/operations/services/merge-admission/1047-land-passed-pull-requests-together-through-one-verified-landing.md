# ADR-1047: Land passed pull requests together through one verified landing

Status: `accepted`
Decision date: 2026-12-28
Amended by: [ADR-1120](../test-reuse/1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md) (a run created after its landing closed ends itself), [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (decision 6), [ADR-1190](1190-take-a-landing-request-before-the-head-has-passed.md) (decision 1)
Amends: [ADR-0802](../continuous-integration/0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md) (decision 3), [ADR-0828](../continuous-integration/0828-verify-a-pull-request-on-its-current-base-and-hold-base-changes-no-event-reported.md) (decision 2), [ADR-0899](../continuous-integration/0899-never-rerun-a-held-head-beside-its-other-verification.md) (decision 4), and [ADR-0997](../continuous-integration/0997-let-a-stale-run-of-a-passed-head-give-way.md) (decision 5): a held head that passed before is no longer rerun; [ADR-0971](../continuous-integration/0971-rerun-a-few-held-heads-at-a-time.md) (decisions 2 and 3: which held heads the sweep reruns, and in which order), [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md) (decision 3: a held head that passed before is not verified again by itself), [ADR-1035](1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md) (Consequences: "Every held head is still rerun"), [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0767](../continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md), [ADR-1000](1000-refuse-the-merge-of-a-held-head-with-a-commit-status.md), `pli_c53584f9490b4f057f51b792`, `pli_9e12ebd8ae306010d0d45192`, `pli_e03bc8fb9e4ad379056c360a`, `pli_a4e33901ee936cbc2f445bb7`, `pli_392c27f6e47ceff39516d560`

## Context

Every merge into `main` holds the other open heads it can turn red, and each held head is verified again on its own. The work grows with the number of pull requests that wait, and each merge can overtake the reruns of the others.

Read from the 673 pull request runs created from 2026-12-25 to 2026-12-27 (UTC), of which 164 were rerun:

- **242 attempts came after the head's first pass.** 130 passed, 73 were cancelled, 35 failed, and 4 had not ended.
- **Two reruns at a time cannot keep up.** ADR-0971 limits them because the account has 20 runners. ADR-1035 made a rerun smaller, but not the number of reruns.
- **Hand-made bundles showed a way out.** Agents joined 5 to 14 approved pull requests on one branch, and one run verified them all.

GitHub offers a merge queue only to repositories an organization owns. This one belongs to a user account.

## Decision

**Passed heads land together. One pull request joins them on the current `main`, Code quality verifies the joined result once, and that result merges.**

1. **An agent asks for an exact head.** `node scripts/quality/landing.mjs land --pull-request <n> --head <sha> --review <pli_...>` writes the commit status `Landing (lervo-landing-v1)` on the head. It refuses a head that is not the pull request's current one, a draft, a head Code quality never passed, a request that names no review record, and a head that record does not approve (`landing_not_approved`, `landing_review_mismatch`, or `landing_approval_unread` when Lervo gives no answer). A later push is not in the queue until someone asks again.
2. **Every requester drives the same queue.** All state is on GitHub: the requests are statuses, and a landing is an open pull request on a `landing/` branch whose body names its heads. Another driver goes on where one stopped. A driver waits two minutes between its steps for every head that waits, up to ten minutes, so the drivers together take about one step in two minutes. Drivers that open the same landing within ten minutes name the same branch. GitHub creates it once, and the others stop there (`opening_elsewhere`). If two landings still open, the lower number stays.
3. **A landing joins up to `LANDING_SIZE` (10) heads.** GitHub's merges API joins them on a branch from the tip of `main`, in the order of [ADR-1097](1097-let-urgent-and-never-failed-heads-land-before-the-heads-of-a-failed-landing.md). A head that conflicts with an earlier one waits for the next landing. A head that conflicts with `main` itself, as Git finds it ([ADR-1083](1083-join-with-git-a-head-that-github-alone-calls-a-conflict.md)), leaves the queue with `landing_conflicts_with_main`. When GitHub refuses a head for another reason twice, while it still answers for the branch, only that head leaves, with `landing_join_refused`. A spent rate limit is no refusal: the next step tries again.
4. **The required checks decide.** The landing is an ordinary pull request with every check of one. It merges only when GitHub allows it, at exactly the verified head. GitHub then marks each joined pull request as merged, because its head is on `main`.
5. **Every landing ends.** The end is read from the newest run together with every check GitHub requires for the landing, not from Code quality alone (`landing-verdict.mjs`):
   - A run that is queued or running is waited for, unless the landing can no longer pass. That is so when a required check other than Code quality failed, or a job the Code quality check needs failed or was cut by its time limit. The landing then ends at the next step and does not wait for the other jobs.
   - A required check that failed ends the landing, with `landing_checks_failed` for Code quality and `landing_required_check_failed` for any other.
   - A needed job that ran out of time ends it with `landing_job_timed_out`, which names the job. GitHub reports such a job as cancelled, so `landing-run.mjs` reads the job's annotation. The run does not start again, because the same work would meet the same limit.
   - A cancelled run leaves its Code quality check failed, whatever its jobs found, so its own jobs are read. When a job that check needs failed, the failure is a verdict and ends the landing with `landing_checks_failed`. Otherwise the run stopped without a verdict.
   - A run that stopped without a verdict waits for the sweep while a hold is open. A newer `main` can cancel a held landing's rerun this way (ADR-0997), and that blames no head. Without a hold the run starts again. After `RUN_ATTEMPTS_LIMIT` (3) attempts the landing ends with `landing_checks_stopped`.
   - When no run goes on and nothing moved for `SILENCE_LIMIT_HOURS` (2), the landing ends with `landing_checks_silent`. This covers a run that never started.
   - A landing that closes cancels its own Code quality runs, because nobody reads their result.
6. **A landing that ended without a pass is halved.** Its heads go back with half its size as their limit, until the head that causes it is alone. If `main` is marked red, the landing closes and blames no head, and none opens until `main` is repaired. The marker comes only after `main` failed twice, so a head that failed alone is judged by the push runs of `main` first (`landing-main.mjs`, `landing-alone.mjs`):
   - The runs that count are the ones for every commit that was the tip of `main` between the landing's opening and its end, because CI joins the landing with the tip of the moment its run starts. For a superseded run, the next run that was not superseded answers.
   - All of them passed: the head leaves the queue with the code of decision 5.
   - One failed or still goes on: the head is set aside. Its status stays pending with `awaits-main=<landing>` and links the failed run, and the other heads land without it. Its requester's driver ends at its next step with `landing_set_aside`, which gives the landing, the reason, and the run. The requester then pushes a fix, or asks for the same head again and waits for `main`. Any other driver settles the head too; when none is left, the requester who asks again moves it.
   - One failed and a later one passed: `main` is repaired, and the head lands with the others again.
   - No run answers, and none moved for `SILENCE_LIMIT_HOURS`: the head leaves with `landing_main_unverified`.
   - A failed check other than Code quality, and an end without a verdict, say nothing about the code. The head then leaves at once.
7. **The sweep leaves a passed held head to a landing.** Its outcome is `awaits_landing`. The hold stays open, so the head still cannot merge on its old pass. The sweep still reruns heads that never passed, and heads that merge themselves: landings, release candidates, and the main guard's reverts. A landing goes first.
8. **A withdrawal outlives what the queue writes.** `withdraw` and the queue write the same status slot, so a split or a release could cover a withdrawal made in between. The queue's own requests carry a link, and a requester's never do. Before such a head joins a landing, and before that landing merges, the newest status without a link is read from GitHub's history. If it is not a request, it is written again and the head is out (`landing-requeue.mjs`).

The driver uses the agent's own `gh` login, because GitHub starts no workflow for a push or a merge made with an Actions token.

Three alternatives were not taken. More reruns at once need runners the account does not have. Dropping the hold would let two changes that break each other reach `main`. `strict` protection makes every head verify again after every merge.

## Consequences

- **Reruns follow landings, not waiting pull requests.** Ten waiting heads need one run instead of ten. A direct merge can cost a landing [one rerun](1086-hold-a-landing-only-for-a-change-of-main-that-can-break-it.md).
- **A held passed head no longer reaches `main` by waiting.** Someone has to ask for it. The hold's summary names the command.
- **A failure before a cancel still counts.** Of the 60 pull request runs cancelled last by 2026-12-27, 51 left the Code quality check failed. In 9 of them a test or a check had failed first, so running them again would repeat a known failure.
- **A failure costs more runs.** One failing head among ten took at most nine runs in the tests. A flaky failure or a lost runner halves the landing too.
- **The verdict on `main` comes hours later.** Over 100 real push runs of `main`, read at 109 moments for a landing of 40 minutes, no moment had the verdict at once. The median wait was 240 minutes, the 90th percentile 436, and all ended as passed. So the requester hears of the failure when the head is set aside, not at the verdict.
- **A broken `main` without a marker still costs runs.** Groups are halved until each head is alone, and only then does `main` answer. A break that came and was repaired within superseded commits has no run, so it is not seen, and the head leaves.
- **A driver in a checkout older than [ADR-1080](1080-run-every-landing-on-mains-own-code-and-let-a-wrongly-split-landing-stand-again.md) runs that checkout's code**, whenever it starts. Without `awaits-main` it reads the head as gone and ends; ask again to go on. Its writes can cover a withdrawal, and it merges without reading the history.
- **A withdrawal can still come too late.** One made after a step read the queue and before GitHub merges, a few calls later, does not stop that merge. Whether this ever happened is unknown.
- **A GitHub outage empties the queue slowly.** If no run starts at all, each landing waits two hours before it is halved, and each head then leaves with `landing_checks_silent`.
- **A refused merge does not stay silent.** When GitHub refuses 15 merges in a row that the checks allow, the driver ends with `landing_merge_refused`. The request stays in the queue.
- **The approval is read once, when a head is asked for.** `land` asks the installed CLI with [`lervo work approved`](../../../../specifications/knowledge/work-records/approvals.md#whether-one-commit-is-approved-pli_ecc4bea1), so a later problem does not take the head out: `withdraw` it. An approved head whose maker or work no record names still lands, and the log says so. Lervo opens a review of what landed past an approval ([ADR-1026](../../../coordination/work-records/reviews/1026-count-a-reviewers-approval-of-a-commit-wherever-it-was-said.md)).
- **A requester can learn the end later.** With five or more heads waiting, up to ten minutes pass between a driver's steps. When all other drivers have ended, the queue also moves only that often.
- **A run created after its landing closed ends itself** (ADR-1120).
- **A fix for a red `main` merges on its own pass.** If it is held, run its Code quality again by hand, as ADR-0971 decision 7 allows. When such a run is cancelled for a newer `main`, nothing reruns it.
- **An unheld passed head can still merge directly.** Joining the next landing avoids overtaking one.
- **A driver that dies before it opens the pull request leaves a `landing/` branch behind.** It can be deleted.
- **Rollback.** Remove the `awaits_landing` outcome, and the sweep reruns passed heads again.

## Verification

- `scripts/quality/test/landing-step.test.mjs` runs the queue on a GitHub double. Ten heads need 1 run and 35 heads need 4. With one failing head at position 1, 4, or 10 of ten, the other nine land and only that head leaves the queue. It also covers a conflict, a red `main`, a pushed head, two drivers, each refusal code, the ends of decision 5, and drivers that open at the same moment.
- `landing-verdict.test.mjs` covers each end and its limit without GitHub. `landing-required-checks.test.mjs` covers how GitHub's check results are read.
- `landing-main.test.mjs` covers what the runs of `main` say, and `landing-alone.test.mjs` what then happens to the head and what its requester hears. `landing-requeue.test.mjs` withdraws a head just before a split and a release write its status; neither reaches `main`.
- **A broken `main` before its marker.** Ten waiting heads ran on the double with a `main` that fails every landing after 5 minutes. Before decision 6 asked `main`, 4 heads that caused nothing left the queue when the marker came after 70 minutes, and 8 when it came after 120. With it, none leaves in either case. This is proved on the double only.
- **One simulated day, before and after decision 5.** 720 steps of two minutes ran on the double with three heads. Before it, none of the three landed in four cases: another required check failed, the run was cancelled without a hold, the run never started, or GitHub refused one head with HTTP 404. With it, the cancelled run and the run that did not start the first time land all three. A head that another check fails, or that GitHub refuses, leaves alone and the other two land.
- **Cancelled runs, on real pull requests.** On 2026-12-27 the verdict was read for the 48 open pull requests, without writing. All 7 whose run was cancelled under an open hold wait for the sweep. An earlier form of this change ended all 7 with `landing_checks_failed`.
- **Calls for 35 waiting requests.** One read-only step on the open landing #2756 made 4 REST and 2 GraphQL calls before the pacing, and 3 and 2 with it. One hour with 35 drivers, run on the double with a virtual clock, took 1,051 steps before and 211 with it. That is 4,204 REST calls an hour before and 633 with it, of the 5,000 that all uses of the login share. GraphQL calls went from 2,102 to 422.
- **A time limit on GitHub.** Run 52179963450 of #2720 lost its ADE conversation job to the 15-minute limit on 2026-12-27 and ended 47 min 42 s later. The code of that day would have started it again, up to 3 attempts. The new end is proved on the double only.
- **Landings on GitHub.** On 2026-12-28 #2726 merged three pull requests and #2738 seven. Each needed two attempts, because a newer `main` held the passed landing.
- `code-quality-workflow.test.mjs` checks that the jobs of decision 5 are the ones the Code quality check needs.
- `landing-github.test.mjs` checks each GitHub call, and `landing-queue.test.mjs` the batches and the pull request body against the repository's own title and ADE review checks.
- `ci-main-moved.test.mjs` and `ci-main-moved-give-way.test.mjs` cover which held heads the sweep still reruns and that a landing goes first.
- **One day on `main`:** 4 attempts after a pass instead of 69. The [roadmap](../../../../roadmap/operations/ci-cost-and-duration.md) has the counts.
