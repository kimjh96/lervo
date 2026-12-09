# ADR-0749: Prepare the ADE release inside its pull request as the release bot

Status: `accepted`
Decision date: 2026-12-07
Amended by: [ADR-0788](../../operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (the bot's ADE preparation is judged as it is and tagged before it merges), [ADR-0803](0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md) (the bot prepares the ADE release on `lervo/release-ade` from `main`, and the in-PR workflow and its label are gone)
Amends: [ADR-0615](0615-version-the-ade-apart-from-the-cli.md) (a workflow prepares the ADE release inside the feature pull request as `lervo-release[bot]`), [ADR-0725](../../operations/services/continuous-integration/0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) and [ADR-0746](../../operations/services/continuous-integration/0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) (the way to bring a stale head up to date depends on its tip)

## Context

ADR-0615 says ADE preparation works inside the feature pull request as [ADR-0564](../../operations/services/0564-prepare-the-release-inside-the-feature-pull-request.md) describes for the CLI. Only the script part was built: `pnpm release:ade:prepare` consumes the ADE intents and writes the version files and notes, and `pnpm release:ade:check` proves them. No workflow runs it, so every ADE release so far was prepared by hand under the owner's account in a separate pull request: #1273, #1300, #1308, and #1356.

That leaves three gaps:

- An agent prepares the release on its own machine and pushes it under the owner's identity, so the release commit does not show that the release tooling wrote it.
- The release wait only recognizes the CLI preparation commit as the bot's. An ADE-prepared head counts as an ordinary head, so its pull-request checks decide, and a stale ADE head is told to run `gh pr update-branch`, which buries the preparation under a user merge.
- Each ADE release costs a second pull request and a second CI cycle for a change that writes four version fields and one notes file.

## Decision

### A workflow prepares the ADE release

- **Trigger.** `ADE release in pull request` (`.github/workflows/ade-release-pull-request.yml`) runs when a same-repository pull request gets the `ade-release` label, or by dispatch with `pull_request=<number>`. The same eligibility rules as the CLI workflow apply: the base is `main`, the head is not `main` or `lervo/release-cli`, and the pull request is open and not from a fork.
- **What it does.** `scripts/release/lib/reconcile-ade-release-pull-request.sh`, through the `ade-pull-request` command of the release workflow entrypoint, does the following in the pull request's checkout:
  - merges current `main` as the bot when the head lacks it, and stops with `release_pull_request_merge_conflict` on a conflict;
  - runs the head's own `pnpm release:ade:prepare --json`, which must report `"prepared": true`, and stops with `ade_release_intent_missing` otherwise;
  - commits the result as `lervo-release[bot]` with the subject `chore(ade): prepare release`;
  - proves it with the head's `pnpm release:ade:check`, which must leave no ADE intent pending, and with a diff that touches only ADE release paths;
  - pushes with a lease on the observed head and dispatches Code quality for the exact prepared commit, because the workflow token's push starts no `pull_request` run.
- **Repeat runs.** A tip that is already the bot's ADE preparation on current `main` is checked again and not regenerated. When `main` has moved, only that tip commit is replaced.
- **One head routine.** Checking out the head, replacing the workflow's own tip, merging `main`, and pushing with a lease live in `scripts/release/lib/release-pull-request-head.sh`, which the CLI script uses too, so both preparations treat a pull request head the same way.
- **No build and no matrix.** ADE preparation writes version fields and notes, so the job runs on Linux and builds nothing. Its commit subject is not the CLI's, so Code quality starts no CLI release matrix for it.

### Order with a CLI preparation

- **ADE first.** The CLI preparation must stay the tip commit, because the CLI workflow replaces only its own tip when it re-prepares, and the release wait asks that tip for the CLI release matrix. The ADE workflow therefore refuses a head whose tip is the CLI preparation, with `ade_release_after_cli_preparation`. A pull request that releases both gets the `ade-release` label first, then the `release` label.
- **One queue per pull request, on the pushing jobs.** Both workflows push to the same head branch, so their `prepare` jobs share the concurrency group `release-pull-request-<number>` and never run at once. The group sits on those jobs and not on the workflows: GitHub starts both workflows for every label, and the run for the other label skips its job. A workflow-level group would put that no-op run in the queue, where it replaces a waiting preparation, or is itself cancelled and read by the release wait as a failed preparation. A job that its condition skips never enters a job-level group.

### The release wait knows the ADE preparation

`wait-release.sh pr`:

- waits while either preparation workflow runs for the pull request and fails when the newest run of either failed;
- treats a head whose tip is the bot's ADE preparation as prepared: it waits for the dispatched Code quality run, and that run decides without a CLI release matrix;
- like any head without a CLI preparation, holds a passed ADE-prepared head until `main`'s CLI version is tagged ([ADR-0588](0588-generate-release-metadata-for-pull-requests-before-the-release-tag.md));
- names the way back for a stale prepared head by its tip: rerun `release-pull-request.yml` for the CLI preparation, rerun `ade-release-pull-request.yml` for the bot's ADE preparation, and run `gh pr update-branch` for any other tip, such as a preparation committed by hand or a review fix pushed on the bot's preparation. Each workflow replaces only its own bot tip, and under any other tip the intent is already consumed, so a workflow would stop on it with `release_intent_missing` or `ade_release_intent_missing`. A tip the wait could not read is read again on its next poll, like any other unknown state, so the wait never names a way back for a tip it did not read. The `release_pr_behind` merge refusal in `lervo` names the same three ways.

### Unchanged

- The ADE tag still comes from `ade-release.yml` on `main`, which finds the `chore(ade): prepare release` commit by subject, whoever wrote it ([ADR-0712](../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)).
- The merge window in `lervo` already recognizes the ADE preparation by subject, whatever its author.
- A preparation committed by hand still works; the workflow is the default, not the only way.

## Consequences

- ADE release commits show the release bot as their author, like CLI release commits.
- An ADE release needs no separate pull request: the feature pull request that adds the ADE intent carries it.
- A pull request that releases both targets runs two preparations in a fixed order. Running the CLI one first means relabelling after the CLI preparation is removed from the tip, which the CLI workflow does not do on its own.
- The CLI preparation's concurrency group moves from the workflow to its `prepare` job and changes its name, so a CLI run already queued under the old name when this lands is not serialized against a new ADE run. Both workflows push with a lease, so a race fails one push instead of losing a commit.
- The CLI `route` job stays outside the group. It only reads, so two route jobs may run while one preparation pushes; its result is used by the `prepare` job that waits in the queue.

## Verification

- `scripts/release/test/ade-release-pull-request-workflow.test.mjs` runs the script against a real Git remote with stubbed `pnpm` and `gh`. It covers the prepared commit, its paths, and its dispatch; a repeat run; re-preparation on moved `main`; a merge conflict; a CLI preparation on the tip; a missing or still pending intent; a failed check; a file outside the ADE release paths, which stops before the push with `Unexpected ADE release preparation path`; and a closed, moved, or ineligible pull request. It also checks the workflow's triggers, permissions, label, and runner, that neither preparation workflow has a workflow-level concurrency group, and that only the two `prepare` jobs, each behind its label condition, share one group.
- `scripts/release/test/deploy-release-wait.test.mjs` covers an ADE-prepared head that waits for and passes on its dispatched run without a matrix, a failed or running ADE preparation, the tag hold, and the stale-head instruction for a CLI, a bot ADE, and a hand-made ADE preparation tip.
- `apps/cli/test/release-merge-window.test.ts` checks that the `release_pr_behind` refusal names all three ways back.
