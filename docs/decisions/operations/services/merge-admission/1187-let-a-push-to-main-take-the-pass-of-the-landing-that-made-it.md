# ADR-1187: Let a push to main take the pass of the landing that made it

Status: `accepted`
Decision date: 2026-12-31
Amended by: [ADR-1211](1211-choose-tests-from-the-proof-sets-that-runs-leave-behind-a-switch.md) (until ADR-1231), [ADR-1231](../test-reuse/1231-stop-choosing-tests-by-earlier-passes-and-take-it-out.md)
Amends: [ADR-0522](../0522-reuse-ci-verification-for-identical-content.md) (a push with a landing's pass skips the jobs, instead of each succeeding through a step), [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 2: not every push runs the suite), [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md) (decision 3: the search halves, and a probe runs only what failed), [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (a pass on `main` may be a landing's), [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md) (a pass without the whole suite says nothing about a head that failed alone), [ADR-1159](1159-run-a-pull-requests-own-tests-first-and-leave-its-dependents-to-the-landing.md) (decision 3: `main` runs the whole suite every six hours, not after each merge), [ADR-1162](1162-verify-the-distribution-before-a-release-candidate-exists.md) (decision 1: a landed push leaves the distribution checks to its landing)
Related: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decision 10, of which this is the first part)

## Context

A landing verifies one tree and is merged while `main` stands where the landing started. `main` then has exactly that tree, and its push runs every test again. On two recorded days, 36 of 53 and 44 of 69 finished push runs of `main` checked a tree that a landing had passed minutes before.

The account has 20 Linux runners, and they are nearly always busy: the jobs of those days took 475 and 463 runner-hours of about 480. So a repeated run makes every other run wait. More shards do not help, because they need more runners.

The push is not without use. It runs the whole suite, and a landing runs only what its change reaches. In the two weeks ADR-1183 counted, 2 of 228 repaired failures were missed by such a selection.

## Decision

1. **A push to `main` takes the pass of the landing that verified its tree.** A passed Code quality run of a `landing/*` pull request leaves the artifact `lervo-ci-landing-<tree>` for seven days. The plan of a push looks for the one of its own tree. It accepts it only when GitHub says that the run came from this workflow, this repository, and a landing branch, and passed. The coverage is then `landed`. The run keeps its plan, the checks of commits and release intent, and the required check. Everything else is skipped.
2. **The whole suite runs on `main` again after six hours.** A push or a scheduled run of `main` that ran every test itself leaves `lervo-ci-main-whole`. When the newest one is older than six hours, is missing, or did not pass, the next push is due and runs every check. A run that took its tests from an earlier run of the same content, as a release merge can, leaves no artifact, so the next push is still due.
3. **A push verifies itself in six more cases.** The plan names the reason in `mainRunReason`. "Everything" means every test file, even for a change of documentation alone; otherwise the push runs what its own change asks for.

   | Reason             | When                                                                                | Runs             |
   | ------------------ | ----------------------------------------------------------------------------------- | ---------------- |
   | `whole_run_due`    | Decision 2                                                                          | Everything       |
   | `rerun`            | The run is a second or later attempt                                                | Everything       |
   | `main_red`         | `main` is marked red, or the mark cannot be read                                    | Everything       |
   | `head_awaits_main` | A head that failed alone waits to hear whether `main` itself is sound               | Everything       |
   | `candidate_failed` | A release candidate failed its own check after the newest whole run of `main` began | Everything       |
   | `tree_not_landed`  | No landing passed on this tree, as after a release merge                            | Its own change's |
   | `landing_unread`   | GitHub gave no answer; the run says so with `ci_landing_unread`                     | Its own change's |

   `candidate_failed` is there because every passed push prepares the next candidate from a newer commit after one failed. A break that the selections missed would leave `main` green and fail one candidate after another, each with a whole run and the build matrix, until the next whole run. Only the check that preparation dispatched counts. GitHub also records a pull request run for a candidate, which fails without starting a job: 80 of the 86 failed candidate runs from 2026-12-25 to 2026-12-31 were such runs. Replayed over 175 pushes of six days, 28 run everything with this rule, 5 of them for a failed candidate; counting every failed run made it 52.

4. **A landed pass is not a full pass.** The guard reads the jobs of a passed push run. Without every test shard it is `partial`. It never makes a commit the good end of a search and never proves a parent for a revert. The guard clears a red mark only for a run in which every test shard passed, so neither a landed pass nor one of documentation alone clears it. A head that failed alone waits past it for a run of the whole suite.
5. **The search halves.** A failed whole run may now have many merges below it. The guard probes the middle one. A pass clears that commit and those below it, and two failures clear those above it. For `n` merges it probes at most `log2(n + 1)`, rounded up, instead of `n`.
6. **A probe runs only the files that failed.** It uses no ADE job and no distribution check (`main_guard_probe`). It runs the whole suite when the failure was not in the tests, or when a failed file does not exist at that commit. Its pass answers for those files and is no full pass.

## Alternatives

- **Drop the whole suite on `main`.** Then nothing sees what the selections miss.
- **Run it on a timer only.** The guard acts on pushes, and a scheduled run marks nothing red. A push that is due is guarded as it was.
- **Run it more often than every six hours.** ADR-1183 chose six. Release merges bring trees that no landing verified, so whole runs already come more often. On the two days 20 and 26 runs would have remained.
- **Trust the merge commit's message.** A landing that merged after `main` moved has the same message and another tree. The tree is what was verified.

## Consequences

- **Runner time.** The push runs of the two days fall from 1,838 to 692 and from 3,381 to 1,291 minutes.
- **Waiting.** `landed_main.py` replayed both days on 20 runners, each over the same 168 pull request and landing runs with a full set of shards. It models queues and does not predict one day.

  | Minutes from start to verdict, median and p90 | First day    | Second day  |
  | --------------------------------------------- | ------------ | ----------- |
  | Before                                        | 80.8 / 117.8 | 50.0 / 87.6 |
  | With this decision                            | 47.8 / 86.2  | 39.8 / 77.3 |
  | With the faster build of step 1 as well       | 38.6 / 69.7  | 31.4 / 66.3 |

- **A release starts sooner.** Preparation starts when a push run of `main` passes, and a landed one takes a few minutes. The candidate still runs every check on the commit to be tagged.
- **A break that a selection missed is seen later.** Before, the push that brought it showed it. Now the next whole run does: up to six hours later, and longer when nothing merges.

## Limits

- The search trusts its good end, which passed up to six hours earlier, and does not test it again. When something outside the repository, such as a date or a runner image, makes every probe fail, the search names the oldest merge below the red one, which is innocent.
- Until that whole run, a landing that does select the broken test fails for a break it did not bring. It is halved, and its last head waits for `main`. That head makes the next push run every check.
- The daily scheduled run finds such a break too, but the guard does not act on it.
- A native source change merged by a landed push leaves no build for later runs, because only runs of `main` may supply one (ADR-0590). Later runs compile until a whole run has built it.
- While `main` is red, other landings stay stopped as before, and the search takes up to two runs for each probe.
- The minutes above are replayed. The measured day after the merge belongs in [the roadmap](../../../../roadmap/operations/test-and-merge-flow.md).

## Verification

- `scripts/quality/test/ci-landed-push.test.mjs`: each reason of decision 3 and what it runs, and receipts from a fork, another workflow, another branch, or a failed run are refused.
- `scripts/quality/test/ci-plan.test.mjs` and `scripts/quality/test/ci-verification-plan.test.mjs`: the plan of a landed push, a due one, a rerun, and a probe; the required check fails when any job of a landed push did not pass.
- `scripts/quality/test/ci-landed-push-red-main.test.mjs`: the plan and the guard in turn, for a push of documentation while `main` is red. It runs every test, and a pass without them clears nothing.
- `scripts/quality/test/main-guard.test.mjs` and `scripts/quality/test/main-guard-search.test.mjs`: a landed pass clears no newer mark and ends no search; for 1 to 32 merges the search names each possible red commit within the stated number of probes.
- `scripts/quality/test/landing-main.test.mjs` and `scripts/quality/test/landing-github.test.mjs`: a landed pass does not settle a head that waits for `main`.
- `scripts/quality/test/code-quality-workflow.test.mjs`: a superseded run publishes neither artifact.

## Rollback

Revert the change. Every push then runs the whole suite again. The older code reads a search under way as waiting for its oldest commit, whose probe may never have started. If one is open at that moment, delete `refs/lervo/main-red`, and the next failed push starts a new search.
