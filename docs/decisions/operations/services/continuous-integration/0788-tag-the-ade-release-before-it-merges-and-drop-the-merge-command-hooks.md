# ADR-0788: Tag the ADE release before it merges and drop the merge command hooks

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0767](0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (decision 2 and the ADE limit: the ADE is tagged before it merges too, and no hook reads a merge), [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) and [ADR-0749](../../../release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md) (the bot's ADE preparation is judged as it is)
Amended by: [ADR-1003](../../../release/packaging/1003-keep-every-waiting-tag-request-and-end-its-wait-when-it-ends.md) (a waiting pinned request is never replaced), [ADR-1221](../merge-admission/1221-merge-a-release-between-two-landings.md) (decision 1: the landing queue merges the tagged candidate)
Supersedes: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) decision 5 (the hold between a release merge and its tag), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) decision 3 (the up-to-date release merge and its window)
Related: [ADR-0588](../../../release/packaging/0588-generate-release-metadata-for-pull-requests-before-the-release-tag.md), [ADR-0686](../../../knowledge/maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), [ADR-0748](../../../coordination/work-records/0748-hold-a-turn-that-merged-while-its-record-has-no-result-commit.md) (superseded by [ADR-0789](../../../coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md)), `pli_74f5686d`

## Context

Three provider hooks read an agent's `gh pr merge` command line and refuse or hold it:

- **Release held** (ADR-0712 decision 5): refuses a merge while `main` carries a CLI release with no `v*` tag.
- **Release behind and its window** (ADR-0725 decision 3): refuses a release merge whose head lacks the base (`release_pr_behind`), then holds every other merge for up to three hours (`release_merge_window`).
- **Merge result** (ADR-0748): holds the turn that merged until its work record names the result commit.

A hook that matches a command string guards nothing when the same merge comes from GitHub's web interface, `gh api` with another spelling, or an auto-merge armed earlier. Each hook stood in for state that the repository can hold itself.

The release hooks guarded one state: `main` carries an untagged release and its `exact` metadata check is red. CI already handles that state:

- A pull request run checks metadata in `generated` mode (ADR-0588), so a red `main` metadata check blocks no pull request.
- The guard marks nothing red for a metadata failure before the tag, and the tag step runs after a failed main check and reruns it once tagged (ADR-0725 decisions 2 and 4).
- Branch protection requires the verification check on every merge path (ADR-0725 decision 5).
- ADR-0767 tags a CLI candidate at its approved head before it merges, so a pinned CLI release never leaves `main` untagged.

The ADE was the remaining case. ADR-0767 left it with the up-to-date merge and the window, because its tag was created only on `main` after the merge.

## Decision

### 1. The ADE release is tagged at its approved head before it merges

`ade-release.yml` takes `pull_request` and `head` inputs on `workflow_dispatch`. Dispatched with them, its checkout step tags the approved head itself:

- **Inputs.** A pull request number that does not match `^[1-9][0-9]{0,8}$` fails with `release_pull_request_invalid`, and a `head` that is not 40 lowercase hex digits fails with `release_pinned_head_invalid`, before anything is read or fetched.
- **Open head.** `gh pr view` must show the pull request open, into `main`, from the same repository, with `head` as its head. The fetched `refs/pull/<number>/head` must still be `head`. Otherwise the step fails with `release_pinned_head_moved`.
- **Preparation.** `head` must be a `chore(ade): prepare release` commit that changes `apps/ade/package.json`, or the step fails with `ade_release_pinned_not_preparation`. No commit on top of the preparation is tagged.
- **Verification.** The newest `CI verification (lervo-ci-v1)` check run of `head` from the `github-actions` app must be completed and successful, or the step fails with `ade_release_pinned_unverified`. GitHub returns one run per check suite, so an older success can sit beside a newer failure or a hold still running; only the newest counts, as branch protection reads it. The newest is the run with the highest `id`, the order GitHub creates runs in: a queued run already carries its queue time as `started_at`, which moves when its job starts, so `started_at` can put an earlier run after a later one.
- **One tag per version.** On a pinned dispatch and on a push alike, an `ade-v<version>` tag that names another commit fails the step with `ade_release_tagged_elsewhere`.

The tag and the GitHub Release follow, as on a push. After the merge, the push run finds the same preparation, which `ade-v<version>` already names, so `tag-ade-release.mjs` reports `ade_release_tagged` and the publish step writes the same notes again.

After the release review approves head `<sha>`, the commands are `gh workflow run ade-release.yml --ref main -f pull_request=<number> -f head=<sha>`, a wait for that run and the `ade-v<version>` tag, and then `gh pr merge <number> --merge --match-head-commit <sha>`. A release merged without a pinned tag, by any path, is still tagged by the push run, as before.

### 2. A tagged ADE version is never prepared again

`planAdeRelease` reads every `ade-v<major>.<minor>.<patch>` tag with `git ls-remote --tags --refs origin` and throws `ade_version_already_tagged` unless the next version is above the highest of them by number. A CLI `v*` tag and a suffixed tag are not ADE versions. A failed read throws. This is ADR-0767 decision 1a for the ADE: while a tagged candidate is unmerged, `main` still names the version before it.

### 3. The release wait judges the bot's ADE preparation as it is

`wait-release.sh pr` judges a head whose tip is `lervo-release[bot]`'s ADE preparation even when it lacks current `main`, as ADR-0767 already does for the CLI. The ADE has no `exact` metadata check, so the preparation's own run is the one that counts. A passed head ends with the pinned dispatch, the tag wait, and the merge command. Any other stale head still ends with exit 3 and `gh pr update-branch`.

### 4. No hook reads a merge command

- **Removed.** The checkout hold that fetched the base and tags for each merge, its refusals (`release_in_flight`, `release_pr_behind`, `release_merge_window`, `release_unreadable`), the window record `lervo/release-merge-window.json`, the attempt record `.lervo/state/knowledge/gh-pr-merge-release-held.json`, and the `gh_pr_merge_release_held` attention are removed from `lervo`. Records left on a host are never read again.
- **Kept.** The adapter's classification of a merge action and its target stays. The owner-rule turn judgment reads it as evidence of what a turn did ([ADR-0738](../../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md)); it never refuses a call.
- **Merge result.** ADR-0748's turn hold also matches the merge command. [ADR-0789](../../../coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md) replaces it: a record with no result commit lands when a head its agent pushed reaches `main`, so a merge through any path lands the record, and the hold is removed.

No event or state is added. The workflow inputs, the refusal codes, `ade_version_already_tagged`, and the wait's output lines are the whole contract.

## Consequences

- No merge path is refused or held by Lervo for a release. A merge from the web interface or `gh api` leaves the same state as `gh pr merge`.
- A release merged behind `main` without a pinned tag leaves `main`'s metadata check red until the tag step runs. No pull request is blocked by it, the guard marks nothing, and the tag step reruns the check.
- An ADE candidate tagged before its merge blocks the next ADE preparation until it merges, as a CLI candidate does.

## Limits

- **Unpinned CLI releases.** A CLI release prepared inside a feature pull request (ADR-0564) is still tagged on `main` after its merge. Between the merge and the tag, `main`'s check is red as described above and is not held.
- **Approval lives outside CI.** As in ADR-0767, the `head` input binds the dispatch to the commit the Lervo review approved.

## Verification

- `scripts/release/test/ade-release-workflow.test.mjs`: the workflow runs on a notes push and on a pinned dispatch with the read permissions; a pinned dispatch checks out only the open, same-repository, verified preparation head; a malformed number or head is refused before any read; a moved, merged, other-base, or fork head, a ref that moved after the read, and a head that is not the preparation are refused; a missing, failed, unfinished, or foreign-app check is refused, and so is an older success beside a newer failed, running, or queued run in either order, a later-created queued run or hold whose `started_at` is earlier, and a success beside a failure started in the same second with a higher `id` are refused, while a newer success after an older failure passes; a version change under another subject and the preparation subject without a version change are each refused; a tag elsewhere is refused on both paths; a release tagged before its merge is left at its tag.
- `scripts/release/test/ade-release.test.mjs`: a version at or below the highest `ade-v` tag is refused, versions compare as numbers (0.9.1 is refused beside `ade-v0.10.0` in either tag order), only `ade-v` tags count, and an unreadable origin throws.
- `scripts/release/test/deploy-release-wait.test.mjs`: a passed ADE head names the ADE pin, not release preparation; a stale bot ADE tip is judged as it is and names no update.
- `apps/cli/test/operating-attention-ownership.test.ts`: attention ownership no longer lists `gh_pr_merge_release_held`.
- `git grep` finds no hook in `apps/cli/src` that refuses or holds a release merge.

## Rollout

1. This ADR, the workflow, the release scripts, the wait, and the hook removal in one pull request, reviewed by Orin. The removal ships as a `minor` CLI change.
2. **Transition.** Until the release that carries this change is installed, the installed hook still refuses a behind release merge. Merge such a release after a pinned tag exists, or after the new CLI is installed.
3. The merge-result follow-up of decision 4, [ADR-0789](../../../coordination/work-records/0789-land-a-record-by-the-heads-its-agent-pushed.md), in its own pull request (Haru).
