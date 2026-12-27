# ADR-1047: Land passed pull requests together through one verified landing

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0971](../continuous-integration/0971-rerun-a-few-held-heads-at-a-time.md) (decisions 2 and 3: which held heads the sweep reruns, and in which order), [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md) (decision 3: a held head that passed before is not verified again by itself), [ADR-1035](1035-rerun-what-mains-change-reaches-after-a-recorded-pass.md) (Consequences: "Every held head is still rerun"), [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0767](../continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md), [ADR-0997](../continuous-integration/0997-let-a-stale-run-of-a-passed-head-give-way.md), [ADR-1000](1000-refuse-the-merge-of-a-held-head-with-a-commit-status.md), `pli_c53584f9490b4f057f51b792`

## Context

Every merge into `main` holds the other open heads it can turn red, and each held head is verified again on its own. The work grows with the number of pull requests that wait, and each merge can overtake the reruns of the others.

Read from the 673 pull request runs created from 2026-12-25 to 2026-12-27 (UTC), of which 164 were rerun:

- **242 attempts came after the head's first pass.** 130 passed, 73 were cancelled, 35 failed, and 4 had not ended.
- **Two reruns at a time cannot keep up.** ADR-0971 limits them because the account has 20 runners. ADR-1035 made a rerun smaller, but not the number of reruns.
- **Hand-made bundles showed a way out.** Agents joined 5 to 14 approved pull requests on one branch, and one run verified them all.

GitHub offers a merge queue only to repositories an organization owns. This one belongs to a user account.

## Decision

**Passed heads land together. One pull request joins them on the current `main`, Code quality verifies the joined result once, and that result merges.**

1. **An agent asks for an exact head.** `node scripts/quality/landing.mjs land --pull-request <n> --head <sha> --review <pli_...>` writes the commit status `Landing (lervo-landing-v1)` on the head. It refuses a head that is not the pull request's current one, a draft, a head Code quality never passed, and a request that names no review record. A later push is not in the queue until someone asks again.
2. **Every requester drives the same queue.** All state is on GitHub: the requests are statuses, and a landing is an open pull request on a `landing/` branch whose body names its heads. Each driver takes one step every two minutes, so another goes on where one stopped. When two landings open at once, the lower number stays.
3. **A landing joins up to `LANDING_SIZE` (10) heads.** GitHub's merges API joins them in number order on a branch from the tip of `main`. A head that conflicts with an earlier one waits for the next landing. A head that conflicts with `main` itself leaves the queue with `landing_conflicts_with_main`. When GitHub refuses a head for another reason twice, while it still answers for the branch, only that head leaves, with `landing_join_refused`. A spent rate limit is no refusal: the next step tries again.
4. **The required checks decide.** The landing is an ordinary pull request with every check of one. It merges only when GitHub allows it, at exactly the verified head. GitHub then marks each joined pull request as merged, because its head is on `main`.
5. **Every landing ends.** The end is read from the newest run together with every check GitHub requires for the landing, not from Code quality alone (`landing-verdict.mjs`):
   - A run that is queued or running is waited for.
   - A required check that failed ends the landing, with `landing_checks_failed` for Code quality and `landing_required_check_failed` for any other.
   - A cancelled run leaves its Code quality check failed, whatever its jobs found, so its own jobs are read. When a job other than that check failed, the failure is a verdict and ends the landing with `landing_checks_failed`. Otherwise the run stopped without a verdict.
   - A run that stopped without a verdict waits for the sweep while a hold is open. A newer `main` can cancel a held landing's rerun this way (ADR-0997), and that blames no head. Without a hold the run starts again. After `RUN_ATTEMPTS_LIMIT` (3) attempts the landing ends with `landing_checks_stopped`.
   - When no run goes on and nothing moved for `SILENCE_LIMIT_HOURS` (2), the landing ends with `landing_checks_silent`. This covers a run that never started.
6. **A landing that ended without a pass is halved.** Its heads go back with half its size as their limit, until the head that causes it is alone and leaves the queue with the code of decision 5. If `main` is red, the landing closes and blames no head, and none opens until `main` is repaired.
7. **The sweep leaves a passed held head to a landing.** Its outcome is `awaits_landing`. The hold stays open, so the head still cannot merge on its old pass. The sweep still reruns heads that never passed, and heads that merge themselves: landings, release candidates, and the main guard's reverts. A landing goes first.

The driver uses the agent's own `gh` login, because GitHub starts no workflow for a push or a merge made with an Actions token.

Three alternatives were not taken. More reruns at once need runners the account does not have. Dropping the hold would let two changes that break each other reach `main`. `strict` protection makes every head verify again after every merge.

## Consequences

- **Reruns follow landings, not waiting pull requests.** Ten waiting heads need one run instead of ten. A direct merge that holds an open landing costs one rerun of that landing.
- **A held passed head no longer reaches `main` by waiting.** Someone has to ask for it. The hold's summary names the command.
- **A failure before a cancel still counts.** Of the 60 pull request runs cancelled last by 2026-12-27, 51 left the Code quality check failed. In 42 of them no other job had failed. In the other 9, a test or a check had failed before anything was cancelled, so running them again would repeat a known failure.
- **A failure costs more runs.** One failing head among ten took at most nine runs in the tests. A flaky failure or a lost runner halves the landing too.
- **A GitHub outage empties the queue slowly.** If no run starts at all, each landing waits two hours before it is halved, and each head then leaves with `landing_checks_silent`. Someone asks again once GitHub works.
- **A refused merge does not stay silent.** When GitHub refuses 15 merges in a row that the checks allow, the driver ends with `landing_merge_refused`. The request stays in the queue.
- **The tool does not check the approval.** The requester names the review record, and the landing's body shows it.
- **A fix for a red `main` merges on its own pass.** If it is held, run its Code quality again by hand, as ADR-0971 decision 7 allows. When such a run is cancelled for a newer `main`, nothing reruns it.
- **An unheld passed head can still merge directly.** While a landing is open, asking to join the next one avoids overtaking it.
- **A driver that dies between the branch and the pull request leaves a `landing/` branch behind.** It holds nothing up and can be deleted.
- **Rollback.** Remove the `awaits_landing` outcome, and the sweep reruns passed heads again.

## Verification

- `scripts/quality/test/landing-step.test.mjs` runs the queue on a GitHub double. Ten heads need 1 run and 35 heads need 4. With one failing head at position 1, 4, or 10 of ten, the other nine land and only that head leaves the queue. It also covers a conflict, a red `main`, a pushed head, two drivers, each refusal code, and the ends of decision 5.
- `landing-verdict.test.mjs` covers each end and its limit without GitHub. `landing-required-checks.test.mjs` covers how GitHub's check results are read.
- **One simulated day, before and after decision 5.** 720 steps of two minutes ran on the double with three heads. Before it, none of the three landed in four cases: another required check failed, the run was cancelled without a hold, the run never started, or GitHub refused one head with HTTP 404. With it, the cancelled run and the run that did not start the first time land all three. A head that another check fails, or that GitHub refuses, leaves alone and the other two land.
- **Cancelled runs, on real pull requests.** On 2026-12-27 the verdict was read for the 48 open pull requests, without writing. All 7 whose run was cancelled under an open hold wait for the sweep. An earlier form of this change ended all 7 with `landing_checks_failed`. The double now leaves the check failed after a cancel, as GitHub does.
- `landing-github.test.mjs` checks each GitHub call, and `landing-queue.test.mjs` the batches and the pull request body against the repository's own title and ADE review checks.
- `ci-main-moved.test.mjs` and `ci-main-moved-give-way.test.mjs` cover which held heads the sweep still reruns and that a landing goes first.
- **Not proved yet:** a landing on GitHub. After one day on `main`, the attempts after a pass are counted again in the same way. The time from the first pass to the merge has no number yet. It will be read for both periods with one script.
