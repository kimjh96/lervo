# ADR-1192: Start what follows a merge from one place and judge main by a dispatched check too

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0725](../continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 1: a dispatch on `main` may take a landing's pass instead of running the full suite; decision 2: the guard reads dispatched checks too), [ADR-1018](../run-recovery/1018-let-a-reruns-own-end-wake-the-main-guard.md) (decision 1: the list starts the guard for an ended check that the token started, when no guard followed it), [ADR-0803](../../../release/packaging/0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md) (Admission: a dispatched run that follows a main check only warns when it is blocked; such a run also keeps an open candidate while `main` moves), [ADR-0712](../continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 3: a dispatched run replaces a candidate only when it follows no main check), [ADR-0741](../continuous-integration/0741-run-main-checks-within-the-runner-cap.md) (decision 3: which runs the guard reads), [ADR-0781](../continuous-integration/0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md) (a dispatched run that follows a main check only warns), [ADR-1044](../main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md) (a dispatched check of `main` joins the group)
Related: [ADR-1183](1183-run-only-what-a-tree-has-no-proof-for-and-merge-from-the-check-itself.md) (decisions 8, 12, and 13, of which this is a part), [ADR-1187](1187-let-a-push-to-main-take-the-pass-of-the-landing-that-made-it.md)

## Context

The landing step of ADR-1183 moves `main` with the token of its own workflow run. GitHub starts no run for what that token does, except a dispatch. Eight workflows would therefore stay silent after such a merge:

| Started by                        | Workflows                                                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A push to `main`                  | `code-quality.yml`, `commit-convention.yml`, `code-quality-main-moved.yml` (the hold), `event-channel-windows.yml` and `ade-release.yml` (by path) |
| The end of Code quality on `main` | `main-guard.yml`, `release-preparation.yml`, `ade-release-preparation.yml`                                                                         |

Sena's trial of the release side found two more breaks. Admission finds no run for the head of `main` and answers `release_exact_ci_not_found`. A plain dispatch of a preparation replaces a sound open candidate, and one for a red `main` ends before the step that only tags.

A key of our own would start every push run, but nobody has decided to open one that can write to `main` and never ends. The token of a run is enough for the merge itself. In run 53033294276 of 2026-12-31 it merged a plain commit, merged a commit that changes a workflow file, moved a branch to such a commit, and created a branch at it. That was on branches without protection. The merge of a pull request into `main` is not measured.

## Decision

1. **A dispatched Code quality run on `main` is a check of `main`, equal to a push's.** It plans as a push does, so it takes the pass of its landing (ADR-1187), and it shares the group of the pushes, so only the newest waits. Its input `base_sha` names `main` before the merge, against which commits and release intent are checked. `scripts/quality/lib/ci-main-check.mjs` holds the one rule. The plan, the receipts, the guard and its search, the last passed base, the history of the test reuse shadow, and the landing's reading of `main` use it. The daily run is still no such check.
2. **One list names everything that follows a merge.** `scripts/quality/lib/main-follow-ups.mjs` holds the table above, with the inputs of each workflow, and reads a path filter from the workflow's own file. A test reads every workflow file and fails when one that GitHub starts for `main` is not on the list.
3. **It starts only what is missing.** It keeps no state. It reads whether the Actions token made the newest merge, which runs exist for it, and which runs follow each ended check that the token started. It looks back six hours and reads every run since then, so a quiet day hides none behind the timer runs. It dispatches the rest and does not end before GitHub lists them. So a step that was cut off is continued by the next one, and nothing starts twice. Runs on the same commit are told apart by their names, which the workflows' `run-name` gives.
4. **A preparation that follows a check behaves as after its end.** `run_id` and `run_attempt` name the check. Before anything of its commit runs, `scripts/release/commands/read-followed-check.mjs` from `main` reads from GitHub that the run is an ended, uncancelled Code quality run on this repository's `main`. Anything else ends with `release_followed_run_invalid`, and an ADE preparation after a failed check with `release_followed_run_failed`; a run GitHub does not answer for ends with `release_followed_run_unread`. This is the guard that ADR-0781 asked for before a dispatch may name a source. The run then keeps a sound open candidate, only tags after a failed check, and only warns when it is blocked. Without `run_id` it is a preparation somebody asked for, as before.
5. **`ade-release.yml` without inputs tags the release that `main` holds,** as the push that merged it does.

## Consequences

- The landing step calls the list before its first step and after each merge ([ADR-1193](1193-let-one-run-on-main-land-what-passed.md)). For a merge made with a person's login GitHub starts everything itself.
- A Code quality run that a person dispatches on `main` now plans as a push. It can take a landing's pass instead of running every test. A rerun of any main check still runs everything (ADR-1187).
- The guard and both preparations now also follow a main check that a person dispatched.

## Limits

- What no step started within six hours is not started any more. A step runs at least every 15 minutes, so this takes an outage of that length. The next merge's check verifies from the last pass and covers it.
- Only the newest merge is looked at. When a step ends between its merge and the first dispatch, and a person merges before the next step, the first merge gets no hold, no check of its commit messages, and no path-filtered run. Code quality verifies from the last pass, so it covers both.
- A rerun keeps the time its run was first made. When a check is run again more than six hours after that, the list does not follow the new attempt.
- A dispatch runs on `main` as it is when GitHub takes it. If `main` moved in that second, the run belongs to the newer commit and the step ends with `dispatched_run_unlisted`; the next one starts what is missing.
- Whether the end of a rerun of a dispatched check starts a `workflow_run`, as a push run's does (ADR-1018), is not measured. Either way the list looks for the run by its name before it starts one.
- No dispatched check of `main` has run on GitHub yet.

## Verification

- `scripts/quality/test/main-follow-ups.test.mjs`: what each merge and each conclusion starts; a person's merge starts nothing; a step cut off before and after each dispatch is continued without loss or repetition; a run that GitHub lists late is not started twice, nor anything after up to 72 quiet hours; the list equals the workflow files.
- `scripts/release/test/release-followed-check.test.mjs`: the commit a followed check gives, every run it refuses, and that both workflows read it first.
- `scripts/release/test/release-preparation-workflow.test.mjs`, `ade-release-preparation-workflow.test.mjs`, and `ci-release-admission.test.mjs` beside it: a run that follows a check keeps the candidate, and one that was asked for refreshes it.
- `scripts/quality/test/code-quality-workflow.test.mjs`, `ci-main-passed-push.test.mjs`, `main-guard.test.mjs`, and `ci-main-moved.test.mjs` beside it: the group, the bases, and the readers take a dispatched check of `main` and no other dispatch.

## Rollback

Revert ADR-1193 first, which calls the list. Then no run depends on it.
