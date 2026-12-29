# ADR-0828: Verify a pull request on its current base and hold base changes no event reported

Status: `accepted`
Decision date: 2026-12-18
Amended by: [ADR-0971](0971-rerun-a-few-held-heads-at-a-time.md) (decision 2: a held base change asks for no rerun; the sweep reruns it), [ADR-1047](../merge-admission/1047-land-passed-pull-requests-together-through-one-verified-landing.md) (decision 2: a held head that passed before waits for a landing)
Amends: [ADR-0786](0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decision 1; [ADR-0802](0802-let-a-hold-name-its-run-and-sweep-ended-runs-instead-of-waiting-on-a-runner.md), decision 3; [Code quality and commit CI](../../../../foundation/code-quality-and-commit-ci.md), "The merge a pull request run verifies"
Related: [ADR-0783](0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md), [ADR-0807](0807-keep-a-held-heads-rerun-on-its-own-selection.md), `pli_57ba1bc575cf91796f9d18cd`

## Context

When a stacked pull request's parent merges, GitHub moves the stacked one to `main` and sends an `edited` event. `code-quality-base-change.yml` takes that event and verifies the head on the new base. Code quality's own runs keep the old base's pass until something runs again.

- **The event does not always come.** From 2026-12-03 to 2026-12-17, open and closed pull requests had 39 base changes. Two started no base-change run: #1428 at 2026-12-08T04:13:47Z and #1765 at 2026-12-17T21:42:55Z. kimjh96 merged both parents, so this is not the Actions token's rule that its own events start no workflow. Run 50160102641's first attempt had passed #1765's head ec7bea56c on `juno/work-ledger-upgrade-fold` at 21:19:02Z.
- **A rerun keeps the event it started from.** The plan step read the base as `github.base_ref`, which GitHub fixes when the event fires. #1753's push to `main` held #1765 at 21:43:11Z and reran run 50160102641. That attempt's plan failed at 21:43:40Z with `fatal: couldn't find remote ref refs/heads/juno/work-ledger-upgrade-fold`, because the branch was deleted when #1753 merged. The next push's rerun at 22:13:39Z and the sweep's at 2026-12-18T00:20:20Z failed the same way. A failed run with no tested base fails its holds as `untested` (ADR-0786), so only a push to the head could verify it again.
- **Nothing looked for a missing event.** A push to `main` holds the heads whose paths it changed, and the sweep reruns runs that ended with a hold open. #1765 was held only because #1753 changed `scripts/quality/function-length-baseline.json`, a shared input. A head that a push does not touch, with no event for its base change, keeps its old base's pass until someone pushes to it.

## Decision

1. **The plan verifies the base the pull request has now.** `ci-current-merge.mjs plan` reads the pull request's base with `GET repos/{repository}/pulls/{number}` and fetches that branch. The event's recorded base is only compared with it; when they differ, the step logs both. When the pull request cannot be read, the plan fails with `ci_current_merge_base_unread` and tests nothing. The plan job gets `pull-requests: read`, and `code-quality-base-change.yml` grants it as the caller.

   Amended 2026-12-28 (`pli_1b295d41c4850d7f18e29bf9`): ADE review and Commit convention find the base the same way, with `ci-current-merge.mjs base`. They compared with `github.event.pull_request.base.sha`, which GitHub keeps from the last push. #2722 sits on #2692; after #2692 merged, ADE review still counted 30 interface files against the old `main`, and #2722 failed although it changes none. A check that cannot read the base fails with the same code. No workflow may use the event's base commit. A squashed or rebased parent still counts, because its commits are not in `main`'s history; only a parent merged with a merge commit drops out.

2. **A push and a sweep hold a base change nothing verified.** `ci-main-moved.mjs` reads every open pull request into `main` with one GraphQL query, each with its newest `BaseRefChangedEvent` or `AutomaticBaseChangeSucceededEvent`. A change counts as verified when, at or after it, one of these started:
   - a `pull_request` run of `code-quality.yml` or `code-quality-base-change.yml` for the same head that did not end `skipped`, by `run_started_at`, else `created_at`;
   - a hold of the head.

   A title edit ends the base-change run as `skipped`, so it verifies nothing. Every other base change is held the way a push holds an affected head: its newest Code quality run is rerun first, then the hold opens with the pull request's `main` commit as its `external_id`. Its summary names the change, the branch it came from, and the time. The `hold` job does this after the push's own holds and skips the pull requests the push held already. The `sweep` job does it before it sweeps.

3. **What cannot be read is an error, never "nothing to hold".** A query with errors or without its list, or more than 1,000 open pull requests, logs a warning and adds the outcome `error` for every pull request. A head whose runs or holds cannot be read is `error`, and the others go on. Either fails the job's process, so its run shows it. A spent budget still stops the job at the release reserve (ADR-0718).

## Consequences

- **A missing `edited` event costs at most one sweep.** The scheduled sweep runs every 15 minutes, and every push to `main` checks too, so a retargeted head is held and rerun without a push or an edit. GitHub may start the schedule late, so the next push to `main` is the bound when it does.
- **A sweep costs one more query, and a call or two per base change.** The query reads up to 100 pull requests a page. Of 20 open pull requests on 2026-12-18, three had base changes, and later runs had verified all three. A verified change stops at the first read that verifies it.
- **The fix reaches a rerun only through the run's own commit.** A rerun checks out the merge commit its event fixed, so it runs that commit's `ci-current-merge.mjs`. A run whose merge commit predates this decision still reads the old base and fails as run 50160102641 did. A stacked branch cut from `main` after this merges carries the fix.
- **The missing-event path is shown only by fixtures until GitHub drops an event again.** Its next occurrence is the first proof in production. The retarget that does send `edited` is shown on the next stacked pull request whose parent merges.

## Verification

- `scripts/quality/test/ci-current-merge.test.mjs` plans against a local API for pull request 1. It tests the branch the pull request now names when the event recorded the deleted `juno/work-ledger-upgrade-fold`, and logs both. It fails with `ci_current_merge_base_unread` and no output on an HTTP 404. The `base` mode is tested the same way, and with a stacked head whose parent merged: against the old `main` it has the parent's file and commit, against the base it finds only its own. `code-quality-workflow.test.mjs` fails when a workflow names the event's base commit.
- `scripts/quality/test/ci-main-moved.test.mjs` checks which runs and holds verify a change: a run or hold at or after it, a rerun by its start, and not one from before, for another head, from a push, or `skipped`. An unknown change time verifies nothing. It reads two GraphQL pages and maps both event types, and fails on errors, a missing list, and the page limit. A later push replays #1765 with run 50160102641: the run is rerun, and then the hold opens on ec7bea56c with `external_id` fde09179b and the change named. A skipped edit run still holds. A later Code quality run, a base-change run, or an earlier hold holds nothing. A pull request the push held is held once. An unread query and an unreadable head are `error` beside the others. Run as the workflow runs them, the hold and sweep processes exit 1 when the query fails, and the hold process exits 0 when it reads it.
- Each of eight reverted conditions fails a test: the event's base read first, a `skipped` run counted, no base-change holds in `hold`, no skip of the push's holds, the sweep's exit code without them, no exit code in `hold`, a rerun judged by `created_at`, and an unread query returning nothing.
