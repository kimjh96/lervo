# ADR-1120: Reuse the ADE verdict of identical inputs and end the run of a closed pull request

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1216](1216-let-an-advisory-of-the-day-fail-only-who-changes-the-dependencies.md) (decision 1)
Amends: [ADR-0522](../0522-reuse-ci-verification-for-identical-content.md) (the ADE jobs are a reusable component); [ADR-0800](../continuous-integration/0800-verify-the-ade-inside-the-required-check.md), decisions 1 and 2 (when the jobs run their steps, and one more input); [ADR-1033](../run-recovery/1033-start-a-run-without-waiting-for-the-one-it-replaces.md) (the plan job also ends its own run); [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md), the consequence "A closed landing can leave a run behind"
Related: `pli_69cd2f65860c5aa5e3718f95`

## Context

Landings wait for runners. Every workflow run created from 2026-12-28T19:00Z to 2026-12-29T19:00Z was read: 1,538 runs and 9,686 jobs.

- **The runners are full.** The jobs took 27,644 runner minutes. The 20 runners the account may use at once offer 28,800 a day. At least 18 were busy for 84% of the time.
- **A landing waits for more than half of its time.** The 27 landings that merged took 19.3 hours together, 10.6 of them waiting on the path that decided the end. The median landing took 32 minutes, the longest 133.
- **The ADE jobs run again on the same files.** Code quality reuses the build, the tests, and the distribution checks of identical content (ADR-0522), but not the six ADE jobs, which came later (ADR-0800). They took 7,354 minutes. Replayed over that day, 1,744 of them, in 20 of 22 pushes to `main`, 11 of 16 dispatched runs, and 1 of 26 landings, repeated a pass on identical ADE inputs. The daily audit is not counted.
- **A closed landing's run can go on to its end.** A landing cancels its runs when it closes. GitHub created the run of #2900 only after that, and it took 140 minutes. It was the only one of the seven closed landings that did.

## Decision

1. **The ADE jobs are a reusable component.** Its digest covers each file for which `decidesAdeResult` answers yes, the same answer by which the plan decides whether a run verifies the ADE at all. A run takes the verdict of an earlier one under the rules of ADR-0522: a completed, successful Code quality run of this repository, in which all six ADE jobs succeeded. Each job keeps its name and passes with one step that names that run. A run that executed all six publishes `lervo-ci-ade-<digest>`.
2. **It does not depend on the other components.** A change outside the ADE makes the tests run again and leaves the ADE verdict usable.
3. **The daily audit reuses nothing,** as before. It catches what changes with time on the same files, such as a new advisory `cargo deny` reads.
4. **The inputs are complete, and a test keeps them so.** One file the ADE reads was missing, `scripts/quality/lib/test-run-directory.mjs`, and is now an input. `ci-ade-scope.test.mjs` fails when a file in the ADE directories imports or runs a file outside them that the scope does not name, or when an ADE package depends on a workspace package outside them.
5. **A run of a closed pull request ends itself.** The plan job reads the pull request and cancels its own run when it is closed. A read or a cancel that GitHub refuses is the warning `ci_closed_pull_request_unread`, and the run goes on.

Two alternatives were not taken. Reuse by the exact tree would lose the verdict to any other file and is no safer while decision 4 holds. A stop at the end of the driver's `close` that waits for GitHub to create the run would hold every close for a case that came once in 78 landings.

## Consequences

- **Less work for the same verdict.** The replay removes about 6% of the day's runner minutes. What this does to the wait is not known before a day is measured.
- **A path the ADE builds from strings is not seen by the test.** It reads imports and `node` commands. The Cargo workspace lies whole inside `apps/ade`.
- **ADR-0800's limit on `packages/core` no longer applies.** No ADE package depends on a workspace package outside the ADE inputs.
- **A cancelled run of a closed pull request leaves a failed check on that head,** as a cancel by the driver does. A reopened pull request starts a new run.
- **Most of the load stays.** Open pull requests took 18,242 of the minutes, 12,079 of them in tests. That is a separate step of the same work.
- **A few more API requests.** A pull request run reads its pull request once, and a run that verifies the ADE looks for one more receipt: one request when there is none, three when there is one. ADR-0718's reserve of 250 stays.
- **Rollback.** Revert the change. Receipts already published are then not read.

## Verification

- `scripts/quality/test/ci-content-reuse.test.mjs`: which files change the digest, a verdict refused when any of the six jobs is missing, no lookup for the daily audit or a run that verifies no ADE.
- `scripts/quality/test/code-quality-workflow.test.mjs`: every step of the ADE jobs is skipped on reuse, the receipt, and the six names against the workflow.
- `scripts/quality/test/ci-ade-receipt.test.mjs`: the scripts as the jobs run them. A run whose ADE jobs only named an earlier run writes no receipt, and a plan that verifies no ADE asks for none.
- `scripts/quality/test/ci-closed-pull-request.test.mjs`, `ci-older-runs.test.mjs`, and `ci-ade-scope.test.mjs`: decisions 5 and 4.
- **Not seen yet:** a run on GitHub that takes an ADE verdict, and the wait over a day after the merge. The work record holds the comparison by the same scripts.
