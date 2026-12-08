# ADR-0786: Verify open pull requests again when main changes what they touch

Status: `proposed`
Decision date: 2026-12-08
Amends: [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The base change's verdict is the required check"; [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md), Consequences
Related: [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md), [ADR-0783](0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), [ADR-0718](0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md), [ADR-0741](0741-run-main-checks-within-the-runner-cap.md), [ADR-0704](0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), `pli_e13b06e0f9a818ce2dde0125`

## Context

Branch protection on `main` requires `CI verification (lervo-ci-v1)` with `strict: false` (ADR-0725, decision 5). A pull request therefore merges on a pass from whatever `main` its last run tested, and only the main guard sees what the merge does.

- **What happened.** On 2026-12-08 #1391 changed only ADR-0742, from 14,574 to 16,372 bytes, and passed on a `main` from 2026-12-07. At 06:26Z #1409 merged e6831f286 as `aa6efca09`, which added 126 bytes to the same file. #1391 merged unchanged at 10:58Z as `62e52a1ad`, and ADR-0742 became 16,498 bytes. Main run 48045163414 failed `Check documentation lifecycle` with "16498 bytes exceeds the 16384-byte document bound". `git merge-tree --write-tree aa6efca09 4b5c1db74`, #1391's head, gives the same 16,498 bytes, so a verification of #1391 on `aa6efca09` would have failed.
- **Why nothing caught it.** `code-quality-base-change.yml` verifies a pull request again only when its base branch changes. Its base stayed `main`; only `main` moved.
- **What the alternatives cost.** In the 24 hours to 2026-12-08, 80 pull requests merged into `main` and Code quality ran 400 times for pull requests.
  - A merge queue is not available to a personal repository (ADR-0704).
  - `strict: true` blocks every pull request behind a moving `main` until `gh pr update-branch` pushes a merge commit. A new head needs a new approval under the team's rules and a new run, and with 80 merges a day most pull requests fall behind again before that run ends (ADR-0725).
  - Verifying every open pull request after every push to `main` gives 944 runs a day for these 80 pushes.

## Decision

1. **A push to `main` selects the pull requests it can turn red.** `code-quality-main-moved.yml` runs `scripts/quality/ci-main-moved.mjs hold` on every push to `main`. It compares the push's `before` and `after` and lists the open pull requests into `main`. It selects:
   - every pull request, with reason `shared_input`, when the push changed a file every verification reads. These are repository root files other than Markdown, such as the lockfile and the lint, format, and TypeScript settings, and the files under `scripts/quality/` or `.github/workflows/`;
   - every pull request, with reason `changes_unknown`, when the compare failed, was not `ahead`, or listed 300 files, the most GitHub shows;
   - each pull request that changed a path the push changed (`same_path`), counting a rename under both names;
   - each pull request whose file list failed or reached 3,000 files (`files_unknown`).

   Selection reads only `main`'s side for shared inputs. A pull request that itself changes a shared input is selected only through a shared path.

2. **The required check is held on each selected head.** Before it holds, `hold` finds the newest Code quality `pull_request` run of the head. A head without one, or whose run GitHub holds for approval (`action_required`), is not held, because nothing would settle the hold. It then opens a check run named `CI verification (lervo-ci-v1)` on the head as `in_progress`, titled `Verification on current main`, with the new `main` commit as its `external_id`. GitHub blocks the merge while the newest check run of a required name is in progress, even beside an earlier pass. #1335 showed this on 2026-12-06 (ADR-0783).
3. **The head's own run verifies it again on the new `main`.** `hold` reads the run again after the hold exists. A finished run is rerun; its plan merges the head into `main`'s tip as it is then (`ci-current-merge.mjs`). A run whose verification job has not started yet finds the hold when it settles. A run whose verification job already started, or a rerun GitHub refuses, dispatches the `wait` job with the run id. `wait` polls the run every 30 seconds for up to 60 minutes and reruns it once it ends with a hold still open. It accepts only `pull_request` runs of `code-quality.yml` or `code-quality-base-change.yml`. Each run id gets one concurrency group, so a second request queues and finds the run settled.
4. **The verification job settles the holds.** After its verdict is written, the step `Settle the holds a newer main opened on this head` runs `ci-main-moved.mjs settle` under `always()`. For each hold it compares the hold's `main` commit with the base the plan tested. When that base contains it (`ahead` or `identical`), the hold takes this verification's verdict: `success`, or `failure` for anything else. When the tested base lacks a hold's commit, the step dispatches `wait` for its own run and settles nothing. When a comparison fails, the hold stays open, so the pull request stays blocked rather than passing on an unchecked base. A run that gave way without a verdict (`superseded`, ADR-0741 and ADR-0783) settles nothing. The step only warns, so it cannot change the verdict the job publishes.
5. **A run that cannot settle is not held.** GitHub reruns a run with the workflow definition it started with. When the verification job lists its steps, a run without the settle step is not held. When the list is empty, a run created before `code-quality-main-moved.yml` was created is not held. A hold on such a head would stay open until a push.
6. **Holding stops at the release reserve.** `hold` reads `rate_limit`, which GitHub does not count, and stops at the calls that leave the reserve ADR-0718 keeps for releases. It then fails visibly, and the pull requests left unheld merge as before this decision. `settle` and `wait` make few calls each and do not stop early.

## Consequences

- **No approval goes stale.** Nothing pushes to a pull request head, so an approved head stays the approved head. A pull request that would turn `main` red is blocked by a failed required check that names the new `main`, and needs a change from its author, as a red `main` would have needed.
- **The extra runs are bounded by what `main` changes.** Replayed over the same 80 pushes, a `same_path` selection gives 99 runs and shared inputs on `main`'s side add 110, so 209 runs fell on 61 of the 79 pull requests open then. Counting shared inputs on the pull request side would give 316. Each rerun selects tests the same way as the first run, so a documentation-only pull request still gets a documentation-only run.
- **The base-change workflow grants `checks: write`.** It calls Code quality, and a called job can hold only the permissions its caller grants. Code quality's verification job now asks for `actions: write` and `checks: write`; every other job keeps its own read-only permissions.
- **Some merges still reach the main guard.**
  - A pull request can merge in the minutes between the push to `main` and the hold. The hold job builds nothing, so the hold lands soon after a runner picks it up.
  - Two changes to different paths can still conflict in meaning, such as a new caller on `main` of a function a pull request renames. The main guard (ADR-0725, ADR-0741) still catches that after the merge.
  - A pull request that changes a shared input is not held for a change to an unrelated path on `main`.
  - A pull request left unheld when `hold` stopped at the reserve.
- **A red `main` blocks every held pull request.** When `main` itself is red, every held pull request on it fails too. The main guard marks that `main` red, and the hold names the `main` commit it was opened for.

## Verification

- `scripts/quality/test/ci-main-moved.test.mjs` replays #1391 against the push that merged #1409. `fixtures/main-moved-1409-push.json` holds that push's `before`, `after`, and 56 changed paths, read with `git diff --name-only aa6efca09^1 aa6efca09`. `hold` holds #1391's head with `external_id` `aa6efca09` and reason `shared_input`, before it reads the run again and reruns it. A `settle` whose verification failed on `aa6efca09` completes that hold as `failure`, so the merge stays refused. With only ADR-0742 changed, #1391 is held for `same_path` and a pull request elsewhere is not.
- The same file covers the selection rules, the newest run, a run held for approval, a verification job that has or has not started, a definition without the settle step, a tested base that lacks a hold's commit, an unreadable comparison, a superseded run, a refused rerun, an unreadable push or file list, the release reserve, the wait's rerun, settled run, base-change run, wrong workflow, invalid id, and timeout, and the API client against a local server.
- `scripts/quality/test/code-quality-workflow.test.mjs` checks that the settle step follows the outcome step and that these two alone run under `always()` after the receipts. It also checks that every caller grants what the called jobs ask for.
- Each of five reverted conditions fails a test: settling for a superseded run, holding a run without the settle step, counting any comparison as covered, swallowing a spent budget while reading files, and waiting on a run of any workflow.

## Rollout

The change takes effect for pushes to `main` after it merges, and only for heads whose newest run started from a definition with the settle step. A pull request whose run started earlier is held only after its next push.
