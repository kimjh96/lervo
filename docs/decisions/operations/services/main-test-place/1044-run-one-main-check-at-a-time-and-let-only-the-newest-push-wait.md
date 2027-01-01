# ADR-1044: Run one main check at a time and let only the newest push wait

Status: `accepted`
Decision date: 2026-12-28
Amended by: [ADR-1187](../merge-admission/1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md) (a pass may be a landing's), [ADR-1192](../merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md) (a check may be dispatched)
Supersedes: [ADR-0983](0983-keep-one-main-run-testing-while-merges-continue.md), [ADR-1011](1011-give-mains-free-test-place-to-the-newest-waiting-run.md), [ADR-1024](1024-leave-mains-tests-to-any-newer-run-that-checks-as-much.md), [ADR-1037](1037-leave-a-main-runs-build-and-ade-checks-to-a-newer-run-at-its-plan.md)
Amends: [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md), decision 1 (replaced) and decision 2 (what a superseded run is, and what the guard does with one); [ADR-0781](../continuous-integration/0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md), decision 3 (the reason `release_tests_cancelled`); [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md), decision 1 (a waiting check is dropped for a newer one); [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), decision 2 (which pushes to `main` run the full suite); [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md), its decision that each run has a group of its own; [ADR-0783](../continuous-integration/0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), decision 2 (a run superseded by a newer `main` commit no longer writes `superseded-by=main_head`); [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The main guard"
Related: [ADR-0803](../../../release/packaging/0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md), `pli_312bf25af684f382f1f2574e`, `pli_b93b362fd2ac36558b8df84a`

## Context

A release candidate needs a `main` commit whose whole run passed. On 2026-12-27 at 16:25Z the last such commit was from 09:10Z, and 24 newer `main` runs were unfinished.

- **`main` waits longest for a runner.** From 10:00Z to 16:00Z that day, the median wait of a `main` push job was 48 to 96 minutes in each hour. For a pull request job it was 6 to 15 minutes. Of the 38 `main` jobs that started in 2.5 of those hours, all 38 were the oldest one waiting. So the jobs of `main` behave like one line that gets a small share of the 20 runners. That is read from the start times; GitHub does not document it.
- **Every overtaken push stands in that line.** Since ADR-1037 a push leaves at the end of its plan, but its plan, its lint, the job that cancels it, and its verdict each wait for a runner first. In the 24 hours before 2026-12-27 12:00Z, 73 of 91 `main` runs were superseded by the time they planned. The newest push waits behind all of these jobs.

A gate that runs as a job cannot fix this, because it needs the runner that is missing.

## Decision

1. **Pushes to `main` share one concurrency group and cancel nothing in progress.** One run goes on to its verdict and only the newest push waits. GitHub drops a waiting run when a newer one arrives. The dropped run has started no job, so it takes no runner to start, to leave, or to end.
2. **A push that brings a release preparation waits like any other; a rerun keeps a group of its own.** No release reads the `main` push run of its own merge. A CLI tag reads the dispatched run of the preparation commit, and a pinned tag of either component exists before the merge (ADR-0767, ADR-0788). So that run needs no exception. A rerun was asked for, so no later push may drop it. Pull requests, dispatched runs, and the daily run keep the groups of ADR-1033.
3. **The gate is removed.** `ci-supersede-gate.mjs`, its two libraries, the `supersede` job, and the plan and build outputs that carried its answer are gone. A run that has started is never superseded by a newer push.
4. **A push verifies what `main` changed since the last pass.** The plan reads the newest passed `main` push run on an earlier commit of this push and uses that commit as its base. So a documentation push that follows dropped code pushes runs their full suite. Without such a run (`ci_main_pass_not_found`), or when GitHub's list cannot be read (`ci_main_pass_unread`), the push runs every check and says why.
5. **Checks of a push's own commits still run for every push.** Commit convention has a run for each commit and now also runs the two release intent checks. Lint reads the push's own commits, as before.
6. **The main guard reruns the newest push once if it was dropped.** GitHub does not promise the order of runs in a group, so an older run could take the newest one's place. Then `main`'s head would have no verdict until the next merge. The guard reruns a cancelled run only at its first attempt and only while no newer push run exists (`newest_push_dropped`). A run that a person cancelled is rerun by the same rule.
7. **A cancelled `main` push run is no verdict, and nothing claims why it was cancelled.** A newer push usually replaced it, but a person can cancel one too, and the run does not say which. Release admission refuses it with `release_tests_cancelled`, which replaces `release_tests_superseded`, and release preparation still starts nothing after it. The receipt of an aggregate verification names `superseded` only for a base change (ADR-0783).

## Alternatives

- **Keep the gate and skip lint too.** The plan, the cancel, and the verdict of each overtaken push still wait in the line.
- **Let GitHub keep every waiting run** (`queue: max`). Each merge would then be tested in turn, and the newest would wait for all of them.
- **Give `main` a line of its own through another ref.** That relies on scheduling that GitHub does not document, and release admission and the guard read runs on `main`.
- **Run the full suite for every documentation push.** Decision 4 does so only when unverified code lies below it.
- **Buy more runners.** That is the owner's choice (`pli_20d2cd9b6ac52e5dd64c98f5`), and this decision does not depend on it.
- **Hold merges until a run passes.** ADR-0767 rejects it.

## Consequences

- **An estimate, not a result.** The 136 pushes of 2026-12-26 and 2026-12-27 were replayed. In fact, the median time from a push to the first passed run that holds it was 209 minutes, with 24 pushes still open. With one run at a time it would be 59 minutes if a run takes 40 minutes, 92 for 60, 144 for 90, and 184 for 120. The replay assumes that every run passes, and how long a run takes in the shorter line is not known.
- **A failing run still finishes.** The newest push waits for it although it cannot pass. A run that hangs holds the group until its job limits end it.
- **The next run waits for the last report job of the one before it,** as ADR-1033 describes. For `main` that wait is accepted, because the runs of one line would compete for the same runners.
- **Fewer commits have a full pass of their own.** A red head is searched with probe runs, as in ADR-0741, decision 3, and the search can cover more commits.
- **An intent failure in Commit convention is seen but does not mark `main` red.** The guard and release admission read Code quality only. The pull request's required check already ran both intent checks before the merge.
- **A dropped push still starts small runs of other workflows:** Commit convention, the main guard, and the hold check of ADR-0786.
- **Not documented by GitHub:** whether a rerun evaluates its group again. If it does, it has a group of its own. If it does not, it joins `main`'s line, where a newer push may drop it.
- **The fallback tag can come later.** When a prepared CLI release was merged without its tag, release preparation tags it after a `main` push run. If the run of that merge is dropped, the newer push's run does it (ADR-0741, decision 2).

## Verification

- **GitHub drops a waiting run without a job.** Six `main` push runs of 2026-12-03 that were cancelled while they waited in a shared group, 47184564528 among them, have the conclusion `cancelled` and 0 jobs.
- `scripts/quality/test/code-quality-workflow.test.mjs`: the group of each event and of a rerun; no push run is cancelled in progress; the intent checks of every push.
- `scripts/quality/test/ci-main-passed-push.test.mjs`, `ci-verification-plan.test.mjs`, and `ci-plan.test.mjs`: which run counts as the last pass, a documentation push above dropped code, and both named reasons for the full scope.
- `scripts/quality/test/main-guard.test.mjs` and `main-guard-search.test.mjs`: the newest dropped run is rerun once, and an older one is not.
- 13 of these conditions were broken in turn, and a test failed each time.
- After the merge, `pli_312bf25af684f382f1f2574e` compares the jobs and runner minutes of superseded runs over a day before and after. `pli_b93b362fd2ac36558b8df84a` compares the time from a merge to the first passed `main` run over busy hours, with the script used before. Until then no improvement is claimed.
