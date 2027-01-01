# ADR-0803: Open the ADE release pull request from main like the CLI candidate

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0749](0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md) (the bot prepares the ADE release on its own branch from `main`, not inside a feature pull request), [ADR-0746](../../operations/services/continuous-integration/0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) (no ADE workflow is a way back for a stale feature pull request)
Amended by: [ADR-1044](../../operations/services/main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md), [ADR-1192](../../operations/services/merge-admission/1192-start-what-follows-a-merge-from-one-place-and-judge-main-by-a-dispatched-check-too.md) (Admission, and when an open candidate stays)

## Context

ADR-0749 prepares the ADE release inside the feature pull request that adds the ADE intent, when someone adds the `ade-release` label or dispatches `ade-release-pull-request.yml`. In practice that left the release to whoever remembered the label:

- An ADE intent merged without the label reaches `main` unprepared, and nothing prepares it until someone opens a pull request by hand. The CLI has had a fallback for that since [ADR-0712](../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md): after `main`'s push Code quality passes, `release-preparation.yml` opens one bot pull request on `lervo/release-cli` from every CLI intent pending there.
- Several merged ADE changes are released together only if one feature pull request carries all their intents, which contradicts batching releases.
- A pull request that releases both targets needs two labels in a fixed order, because the CLI preparation must stay the tip (`ade_release_after_cli_preparation`).

## Decision

### A bot opens one ADE release pull request from main

- **Trigger.** `ADE release preparation` (`.github/workflows/ade-release-preparation.yml`) runs on the same triggers as `release-preparation.yml`: a completed `Code quality` run of a `main` push from this repository, or a dispatch on `main`. Only a run that concluded `success` prepares; a superseded or failed run is no verdict ([ADR-0741](../../operations/services/continuous-integration/0741-run-main-checks-within-the-runner-cap.md)).
- **Admission.** A run whose checkout has no `.changes/ade/*.yaml` ends without Node or dependencies. Otherwise `check-release-ci.mjs --plan` admits the source exactly as for the CLI candidate: the main run passed its required jobs, and a dispatch names `main`'s head only after that head's push run passed, and a blocked dispatch fails with its reason ([ADR-0781](../../operations/services/continuous-integration/0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md)).
- **What it does.** `scripts/release/lib/reconcile-ade-release-candidate.sh`, through the `ade-candidate` command of the release workflow entrypoint, commits `pnpm release:ade:prepare --json` on the source as `lervo-release[bot]` with the subject `chore(ade): prepare release` on the fixed branch `lervo/release-ade`. It proves the commit with `pnpm release:ade:check --json` (no intent left), a diff limited to the ADE release paths, and a clean worktree. It then pushes with a lease on the branch's observed commit, opens or edits the pull request, and dispatches Code quality for the exact commit with `base_sha` set to the source.
- **Pull request body.** `scripts/release/lib/ade-release-pr-body.mjs` writes every section of the pull request template inside one managed block, and on an existing pull request replaces only that block. A body it cannot own stops the run with `release_pr_body_ownership_unknown` before the push.
- **An open candidate stays while main moves,** under the CLI candidate's rules: a run that is not a dispatch keeps it when it is not `CONFLICTING` and either the source is already in it, or its newest completed dispatched Code quality run did not end `failure`, `timed_out`, or `startup_failure` and its source is an ancestor of the new source. A kept candidate only gets its verification dispatched once. ADE intent merged after the preparation waits for the next release.
- **Reuse.** When the branch tip is the bot's ADE preparation of the same source, it is checked again and not regenerated, and nothing is pushed. Any other commit on the branch is replaced.
- **No build and no matrix.** As in ADR-0749, the job runs on Linux, builds nothing, and starts no CLI release matrix.

### The in-PR path is removed

- `ade-release-pull-request.yml`, `reconcile-ade-release-pull-request.sh`, its `ade-pull-request` command, and the `ade-release` label have no use and are deleted. The `ade_release_after_cli_preparation` order rule goes with them: the CLI preparation is the only one inside a feature pull request.
- `release-pull-request.yml` and `release-pull-request-head.sh` refuse `lervo/release-ade` as a head, as they refuse `main` and `lervo/release-cli`, so the CLI preparation never lands on the ADE candidate.
- `wait-release.sh pr` reads only the CLI's in-PR preparation workflow.

### Unchanged

- The ADE release pull request is tagged before it merges through the pinned dispatch of `ade-release.yml` ([ADR-0788](../../operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md)). That workflow checks the pull request, its head commit's subject and ADE version change, and the head's `CI verification (lervo-ci-v1)` check, and not the head branch's name, so the bot's branch needs no change there.
- `wait-release.sh pr <number>` already judges the bot's ADE preparation as it is: it waits for the dispatched Code quality run, needs no matrix, and names the pinned tag before the merge. Find the number with `gh pr list --head lervo/release-ade`.
- CI recognizes the preparation commit by subject on any branch, in the main guard. A `main` push that brings one waits in the same concurrency group as any other push ([ADR-1044](../../operations/services/main-test-place/1044-run-one-main-check-at-a-time-and-let-only-the-newest-push-wait.md)).
- Preparing a version already tagged at an unmerged candidate stops in `pnpm release:ade:prepare` with `ade_version_already_tagged`, before any push.

## Consequences

- Every ADE intent that reaches `main` gets a bot release pull request without anyone remembering a label, and several merged ADE changes ship in one release.
- An ADE release costs one more pull request and one dispatched Code quality run, which ADR-0749 avoided. The CLI pays the same for its fallback candidate.
- A feature pull request no longer carries its ADE release, so its author cannot ship the ADE from that pull request alone. The release train prepares, tags, and merges the bot pull request instead.
- `release_candidate_failed` takes the workflows to read as arguments, because an ADE candidate has no CLI release matrix run.

## Verification

- `scripts/release/test/ade-release-preparation-workflow.test.mjs` checks the workflow's triggers, permissions, concurrency, job condition, and step order. It runs the script against a real Git remote with stubbed `pnpm` and `gh` and covers: no intent; the first pull request, its six paths, and its dispatch; a kept candidate on moved `main` and its single dispatch; a failed candidate whose source `main` has not moved past; refresh on a dispatch, a conflict, a failed or timed-out verification, and a rewritten `main`; a cancelled verification, which keeps the candidate; reuse of the bot's own preparation, which keeps the unmanaged body; replacement of a foreign commit on the branch; a refused, mismatched, or still pending preparation and a stray path, each of which pushes nothing; and a body it cannot own. Nine mutations of the script, one per rule, each fail it.
- `scripts/release/test/release-preparation-verify.test.mjs` checks the proof that the CLI and ADE preparations share in `scripts/release/lib/release-preparation-commit.sh`. It uses a temporary Git repository. A missing source commit, a broken index, a path outside the release, an uncommitted file, a failed ADE check, and a pending ADE intent each stop with their own code and explanation.
- `scripts/release/test/release-pull-request-workflow.test.mjs` checks that the CLI workflow refuses `lervo/release-ade` as a head, and `scripts/release/test/deploy-release-wait.test.mjs` that the wait reads no ADE in-PR workflow.
