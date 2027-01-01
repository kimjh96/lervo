# ADR-0767: Tag a pinned release candidate before it merges and never hold main

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-0781](0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md) (how a fallback train gets a fresh candidate), [ADR-0788](0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md) (decision 2 and the ADE limit: the ADE is tagged before it merges, and no hook reads a merge), [ADR-1003](../../../release/packaging/1003-keep-every-waiting-tag-request-and-end-its-wait-when-it-ends.md) (a waiting pinned request is never replaced), [ADR-1221](../merge-admission/1221-merge-a-release-between-two-landings.md) (the landing queue merges the tagged candidate)
Amends: [ADR-0712](0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (decision 4: the tag step can read a pinned release pull request), [ADR-0725](0725-test-what-a-pull-request-affects-guard-main-and-merge-a-release-only-up-to-date.md) (decision 3: a tagged CLI release merges behind the base and opens no window), [ADR-0746](0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md) (the bot's CLI preparation is judged without current `main`)
Supersedes: [ADR-0750](0750-refresh-a-kept-release-candidate-once-from-the-release-wait.md) (the release wait no longer refreshes a candidate)
Amended by: [ADR-0781](0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md)
Related: [ADR-0572](../../../release/packaging/0572-commit-cli-release-metadata-only-when-a-release-is-prepared.md), [CLI version and release management](../../../../distribution/cli-version-management.md), owner rule `rule_4506ba89347d1c01582d2042`, `pli_bfd382cb`, `pli_986b978e`

## Context

A CLI release had to reach `main` before it could be tagged, and it had to contain `main` when it merged:

- `main` checks its release metadata `exact` while its CLI version has no tag (ADR-0572). A release merge that lacks newer commits on `main` leaves metadata those commits outdated, and `main` fails until the tag exists. That deadlocked v0.86.0 (ADR-0712, Limits).
- ADR-0725 decision 3 therefore refuses an agent's merge of a release pull request that does not contain the base (`release_pr_behind`). The refusal opens a release merge window that holds every other agent merge for up to three hours.
- ADR-0750 made the release wait refresh a kept `lervo/release-cli` candidate that lacked `main`. A busy `main` outran the refresh and ended the wait with exit 3.
- The release skill's train step 2 told every teammate to "hold all merges" so that one refresh was enough.

So every train froze `main`, which ADR-0712 decision 5 had ruled out: "an open release pull request holds nothing". On 2026-12-07 the owner asked for #1416 (v0.94.0) to ship and for later releases to be cut from a pinned commit without freezing `main` (`pli_bfd382cb`). v0.94.0 shipped as annotated tag `6670419ab` on preparation `19496e4c4`, merged as `0084eb9cf`.

The freeze served one purpose: keeping `main`'s exact metadata check green between the release merge and its tag. A tag that exists before the merge serves it without holding anything.

## Decision

### 1. A passed candidate is tagged before it merges

`release-preparation.yml` takes optional `pull_request` and `head` inputs. Dispatched with them, the run is tag-only and pinned:

- **Approval.** `head` is the full SHA of the head that the release review approved, as `gh pr merge --match-head-commit` names it. Dispatching with it is the approval, and only that commit is tagged. The step fails before any fetch when `head` is not 40 lowercase hex digits, and it fails without tagging when the pull request's head has moved from it.
- **Source.** `reconcile-release-tag.sh` fetches `refs/pull/<number>/head` and reads the version and the bot's preparation from that head instead of from `main`. A value that is not a pull request number (`^[1-9][0-9]{0,8}$`) fails the step before any fetch. When no `lervo-release[bot]` preparation in that head sets the version, the step fails and names the pull request. The approved head must be that preparation itself, so no commit on top of it is published.
- **Admission.** The tag still needs the preparation's own dispatched Code quality run, passed with full coverage and exact metadata. That run must be the one release preparation dispatched with the Actions token, whose actor is `github-actions[bot]`. A commit's author name is not an identity, and a run that a person dispatched never admits a tag. `check-release-ci.mjs --full --prepared` also admits the approved head of the pinned pull request when the pull request is open, targets `main`, comes from the same repository, and its head is still that commit. A pin without `--full --prepared` throws `release_pin_needs_prepared_tag`. A pull request number that is not a number throws `release_pull_request_invalid`, and a `head` that is not a full SHA throws `release_pinned_head_invalid`.
- **Effect.** The tag names the preparation commit, as ADR-0712 decision 4 already does, and the CLI release matrix runs for it. The candidate step never runs on a pinned dispatch, so it neither refreshes nor replaces the candidate.

After the review approves head `<sha>`, the command is `gh workflow run release-preparation.yml --ref main -f pull_request=<number> -f head=<sha>`, then `wait-release.sh tag <version>`.

### 1a. A tagged version is never prepared again

A review can send a candidate back after its tag. `main` still names the version before it, so the next preparation would compute the tagged version again. `createReleasePreparationPlan` reads every CLI tag with `git ls-remote --tags --refs origin`, keeping `v<major>.<minor>.<patch>` and leaving out `ade-v*`, and throws `release_version_already_tagged` unless the next version is above the highest of them by number. Equal is not enough: a pull request prepared in its own branch uses only its own intent, so while a minor candidate tagged `v0.2.0` is unmerged, a patch prepared from `main` at `0.1.0` would publish `0.1.1` after it, and a host follower skips every release at or below its active version. A failed read throws. The candidate that carries the tag merges as it is: a conflict is resolved by merging `main` into its branch, which keeps the tagged commit as an ancestor. What the review found goes into the next release. On a pinned dispatch, a tag that names another commit fails the step instead of passing.

### 2. A tagged CLI release merges behind the base

With the tag in place, `main`'s metadata check runs in `generated` mode for that version, so the release merge cannot turn `main` red even when `main` moved since preparation. The release merge itself edits the release metadata and consumes intent, so two checks treat it as the tagged release it is:

- **Metadata mode.** A change that edits the release metadata is `generated` when the tree's CLI version has a tag and the committed files are byte-identical to the tag commit's. Any other edit stays `exact`.
- **Direct-main completion.** A push passes as `release_tagged` when the tag of the tree's CLI version is in its history, it leaves nothing uncommitted, and its tree is the one Git makes by itself from the push's base and the tag (`git merge-tree --write-tree`). Both may have changed one file in different lines. Whatever else the merge adds, undoes, or settles by hand gives another tree and fails, such as a revert of the next release's work. A base that already holds the tag merges to itself, so a later push gains nothing from it. Intent that merged after the tag stays pending for the next release. The tag's admission already proved its preparation complete.

v0.97.0 showed both were missing: its candidate merged after #1569, #1571, and #1552, and `main`'s run for the merge, 2363f5c0c, failed `release_artifact_mismatch` and `release_intent_not_consumed`. Until 2027-01-01 the completion check compared whole files with the tag. After v0.111.11 was prepared, #3296 changed a script in `apps/cli/package.json`, whose version the release changes too, so the merge `4cfa20487b` failed twice and `main` was marked red for four minutes.

The provider hook's checks change to match:

- **Behind.** A head that adds the bot's CLI preparation is not refused with `release_pr_behind` when a `v*` tag names that head itself (`git tag --points-at <head> --list 'v*'`, which also lists an annotated tag by the commit it peels to). The hook reads local tags, which its first fetch brought, so it asks the remote nothing (ADR-0700). A commit added on top of the tagged head is untagged, so that head is refused again.
- **Window.** A tagged CLI release opens no window. A CLI window that is already open holds nothing once a `v*` tag names its recorded preparation.
- **Refusal text.** `release_pr_behind` first names the pinned path for a CLI release, then the ways to bring a head up to date.

ADE releases keep ADR-0725 decision 3 unchanged. ADR-0712 decision 5 is unchanged: between a release merge and its tag, agent merges are refused. A release tagged before its merge leaves no such interval.

### 3. Nothing holds `main`

- **No hold.** The train no longer asks anyone to hold merges. Intent merged while a candidate waits goes into the next release, as batching asks (`rule_4506ba89347d1c01582d2042`).
- **No refresh.** `wait-release.sh release-pr` judges the candidate as it is, by its newest dispatched runs. ADR-0750's refresh, with its reads of `main`'s head and check and its dispatch, is removed.
- **The bot's CLI preparation is judged as it is.** `wait-release.sh pr` judges a head whose tip is the bot's CLI preparation even when it lacks current `main`. A head with any other preparation still ends with exit 3 and the way back for its tip (ADR-0746).
- **The pinned step comes next.** Both stages end a passed CLI candidate with the pin command, the tag wait, and `gh pr merge <number> --merge --match-head-commit <sha>`.

No event, state, or record is added. The workflow input, the admission error codes, and the wait's output lines are the whole contract.

## Consequences

- A release train no longer stops other work. Feature pull requests keep merging while the candidate is verified, tagged, and merged.
- The tagged bytes are still exactly the bytes the preparation's own runs verified. The merge into `main` adds only the release metadata and notes of a tagged version.
- The release merge can land behind `main`. Its merge commit is the first commit on `main` with that version, and the next main check reads the metadata in `generated` mode.
- A candidate left open for a long time is not refreshed. Its tag still names what it verified, and the next release carries what merged meanwhile.

## Limits

- **ADE releases.** The ADE keeps the up-to-date merge and the window. Its tag is created on `main` by the ADE release workflow, and pinning it is not designed here.
- **A tagged candidate blocks the next preparation.** Until the candidate that carries `v<version>` merges, every preparation from `main` whose version is not above it fails with `release_version_already_tagged`. A preparation made before the tag, such as one kept open from an earlier run, fails its pinned tag step with `Release tag v<version> already names <commit>`. Merge the tagged candidate first. After that merge, a late run from a source that lacks it prepares nothing and passes (ADR-0712, decision 3).
- **Approval lives outside CI.** The repository has one GitHub account, so a GitHub review cannot approve a release, and the reviewer's approval is a Lervo record that CI cannot read. The `head` input binds the dispatch to the one commit that approval names. Its authority is the same as `gh pr merge --match-head-commit`, which the release merge already needs.
- **Hooks outside Lervo.** As in ADR-0712, a merge from GitHub's web interface or an auto-merge armed earlier is not read by the hook. Merge only through `gh pr merge --merge --match-head-commit`.

## Verification

- `scripts/release/test/reconcile-release-tag.test.mjs`: a pinned pull request's approved head is tagged and main returns to the run's source; `0`, `abc`, `1;true`, and an 11-digit number are refused before any fetch; an empty, short, uppercase, or suffixed `head` is refused before any fetch; a head that moved, an approved head that is not the preparation itself, and a version already tagged elsewhere fail without admission or tag; a pinned head without a preparation fails and names the pull request.
- `scripts/release/test/release-preparation.test.mjs`: a version at or below the highest CLI tag is refused with `release_version_already_tagged`, versions compare as numbers (`0.2.0` is below `0.10.0`), `ade-v*` and suffixed tags are not read as CLI versions, the default reader lists a bare origin's lightweight and annotated CLI tags and refuses preparation below them, and an unreadable origin throws.
- `scripts/release/test/release-preparation-workflow.test.mjs`: the `pull_request` input makes the run tag-only and passes the pin to the tag step, and the main check rerun stays limited to `workflow_run` events.
- `scripts/release/test/ci-release-admission.test.mjs`: a pinned pull request admits only its approved head, only while it is open, targets `main`, comes from the same repository, and still has that head; a number or a `head` that is malformed throws before any read; a dispatched run admits only when its actor is `github-actions[bot]`; `check-release-ci.mjs` with a pin and without `--full --prepared` exits with `release_pin_needs_prepared_tag`.
- `apps/cli/test/release-merge-window.test.ts`: the refusal names the pinned path; once a tag names the head, the release and a held merge both run; a fresh behind release with a tagged head opens no window; a commit added on top of the tagged head is refused again; an `ade-v*` tag on the CLI preparation frees nothing, and a `v*` tag on an ADE preparation frees neither its merge nor its window.
- Mutation check: removing each guard above (the CLI-only tag reads in the hook, the `v*` filter, the pin flag check, the head match, the head format, the actor, the tag step's three pinned refusals, the version-tagged refusal, its at-or-below comparison, the numeric comparison, the highest-tag choice, the CLI tag pattern, and the default reader's remote read) fails at least one of these tests.
- `scripts/quality/test/ci-verification-plan.test.mjs`: a release merge after `main` moved is `exact` before its tag and `generated` after it, for the push and for a pull request run of the candidate, and a later edit that differs from the tagged files is `exact`.
- `scripts/release/test/release-completion-check.test.mjs`: the same merge with pending intent for the next release is blocked with `release_intent_not_consumed` before its tag and passes as `release_tagged` after it; uncommitted bytes, a merge that adds bytes the tag never had, a merge that deletes or reverts what `main` changed after the merge base, a squash merge that keeps the tag commit out of history, and a later push whose base already holds the tag, even one that returns a file to the tagged bytes, and a merge whose conflict was settled by hand or committed with its markers, are blocked. A merge passes when `main` changed another line of a file the release changes. Removing the history, clean-tree, or merged-tree guard, or the metadata byte comparison, fails at least one of these tests.
- `scripts/release/test/deploy-release-wait.test.mjs`: a stale bot CLI preparation is judged as it is and its success names the pin command; preparation results are reported before any verification; the release candidate is judged without reading or refreshing `main`.

## Rollout

1. This ADR, the workflow and release script changes, and the hook change in one pull request, reviewed by Orin (Sena). The hook ships as a `minor` CLI change.
2. **Transition.** Until the release that carries this hook is installed, the installed v0.94.0 hook still refuses a behind release merge. For that release, bring the head up to date (`gh workflow run release-pull-request.yml -f pull_request=<number>` or the release candidate's dispatch) or merge it after the new CLI is installed. The tag step change works from the first `main` that carries it.
3. Over the next three trains, count merges held by a release (expected 0) and release merges that turned `main` red (expected 0). v0.97.0 counted one red merge, which the metadata mode and direct-main completion checks in decision 2 remove; the count restarts from the release after them.
