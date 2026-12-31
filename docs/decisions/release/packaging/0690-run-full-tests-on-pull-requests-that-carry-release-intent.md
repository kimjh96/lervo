# ADR-0690: Run full tests on pull requests that carry release intent

Status: `accepted`
Decision date: 2026-11-30
Amended by: [ADR-0725](../../operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (main's full suite covers pending intent), [ADR-1162](../../operations/services/merge-admission/1162-verify-the-distribution-before-a-release-candidate-exists.md) (pending intent no longer decides which runs check the distribution)
Supersedes: [ADR-0592](0592-leave-pull-requests-with-release-intent-to-the-preparation-run.md) (a pull request with pending intent ran only quality checks on its own events)

## Context

ADR-0592 let a `pull_request` run skip the build, tests and distribution when the merge commit added a CLI release intent. It rested on one premise: every such pull request is prepared before it merges (ADR-0564), and the preparation's dispatched run tests the prepared commit in full.

That premise no longer holds. Releases are batched: intents merge unprepared, and release preparation later opens `lervo/release-cli` for the batch. None of the 60 pull requests merged from 2026-11-23 to 2026-11-30 carried the `release` label that starts per-PR preparation. Of those 60, 26 (43%) added a CLI intent, so their own runs tested nothing, and their first tests ran on `main` after the merge.

Twice this turned `main` red:

- #812 passed locally on Node 26 and failed on CI's Node 22.13.
- #822 merged as `8ad1372af` with four failing tests in three shards, run 46531364864. Its author had run only the tests next to the change. The fix, #840, then needed an intent of its own, so its pull request run could not test it either.

The author-run local check that was supposed to stand in for the skipped shards caught neither case. A pull request could also run its shards only by leaving its intent out, which hides release impact.

## Decision

- **Release intent never defers tests.** The CI plan no longer selects a `release_pending` coverage. A `pull_request` run selects `documentation_only` or `full` from its changed paths alone, whether or not it adds an intent, and an intent file is not documentation.
- **The aggregate has two coverages.** `CI verification (lervo-ci-v1)` accepts `full` and `documentation_only` only; a run that claims `release_pending` fails.
- **The deploy skill's merge gate judges such a head by its checks.** `wait-release.sh pr` no longer holds back an unprepared head because it carries intent. Its checks now ran the tests, and the existing wait for `main`'s release tag still applies.
- **Unchanged:**
  - every `push`, dispatch and scheduled run;
  - the preparation's dispatched run for a prepared commit;
  - distribution, which `push` and `pull_request` runs still require only when no intent is pending anywhere in the checked-out tree, including intents already waiting on `main`; that rule follows release metadata, not this pull request's own intent;
  - the release admission, which reads only runs on `main`.

## Consequences

- **Spend:** ADR-0592 answered the owner's ruling of 2026-11-19 that GitHub Actions spend was too high, and saved about 55 job-minutes per push to such a pull request. This decision spends most of that saving again: each such push now builds and runs the four test shards. Distribution stays skipped while an intent is pending on `main`. The last two full main runs spent 1,713 and 2,381 shard-seconds, about 29 and 40 job-minutes of runner time, before the build. About four such pull requests merged a day in the observed week, and each of their pushes now adds that time.
- **Latency:** shards run in parallel, so a pull request waits for its longest shard. In those two runs that was 465 and 716 seconds, about 8 and 12 minutes.
- **Earlier failures:** a test that the change breaks fails on its own pull request, before the merge, instead of on `main`, where it blocks every later merge and release.
- **No bypass:** adding or removing an intent no longer changes which jobs run, so leaving an intent out to get tests, as #840 first did, is no longer needed.
- **Rollback:** revert this change; pull requests with intent then skip tests again under ADR-0592.

## Verification

- `scripts/quality/test/ci-verification-plan.test.mjs` builds real merge commits. A pull request that adds an intent with code, and one that adds only an intent, both select `full`. `push` and dispatch stay `full`. The aggregate fails a `release_pending` run.
- `scripts/release/test/deploy-release-wait.test.mjs` admits an unprepared head that carries intent once its checks passed, without reading `.changes/`.
