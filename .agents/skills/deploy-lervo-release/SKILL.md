---
name: deploy-lervo-release
description: Deploy a published Lervo CLI release to the whole fleet in one pass. Use whenever the owner asks to release, deploy, roll out, upgrade, or migrate Lervo, or after a `v<version>` tag and its CLI release matrix succeed. Covers the global lervo CLI, the knowledge host service, delegations, and `lervo upgrade` on every registered repository. Lervo runs on one Mac; the Hub, workers, and the WSL host are retired (ADR-0694).
---

# Deploy a Lervo release to the whole fleet

A deployment is never partial. Unless the owner names an exception, one deployment updates every item below on every host. Do not ask which parts to include.

## Run a release train

Releases are batched (owner rule: batch releases, never one per change). A train is every merged pull request with a release intent since the last tag. Since [ADR-0767](../../../docs/decisions/operations/services/continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md) (2026-12-08), a train cuts the release from a pinned commit and never holds `main`:

1. **Collect.** Ask teammates directly what they want in the train; the owner is not a router. Every change that deletes data, adds an automatic effect, or changes a stored format gets an adversarial review by an agent other than its author before it merges.
2. **Pin.** The train is the release pull request as it stands: a feature pull request whose tip is the bot's `chore(cli): prepare release`, or the fallback `lervo/release-cli` candidate. Nobody holds merges, and intent merged from now on rides the next train ([ADR-0767](../../../docs/decisions/operations/services/continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md)). Pause the follower on every host with `lervo host upgrade --follow --pause`. When the open `lervo/release-cli` candidate lacks merges the train needs, close it with a comment rather than dispatching `release-preparation.yml`: preparation keeps an open candidate, and a dispatch prepares only once `main`'s exact head has a passed push Code quality run, which a busy `main` rarely gives. A blocked dispatch fails with that reason ([ADR-0781](../../../docs/decisions/operations/services/continuous-integration/0781-fail-a-blocked-dispatched-release-preparation-with-its-reason.md)). The next passed `main` check then prepares a fresh candidate from its own commit. A candidate whose own Code quality or release matrix failed needs no closing: the next passed check of a newer `main` commit refreshes it (ADR-0712 decision 3).
3. **Verify the candidate.** Run `scripts/wait-release.sh pr <number>`, or `scripts/wait-release.sh release-pr` for the fallback. Either judges the candidate as it is, by its own dispatched Code quality and CLI release matrix runs; it neither needs nor waits for current `main`. On success it prints the pin command for that head.
4. **Tag before the merge.** Once the release review approves head `<sha>`, run `gh workflow run release-preparation.yml --ref main -f pull_request=<number> -f head=<sha>`, then `scripts/wait-release.sh tag <version>` with the version in the candidate's `apps/cli/package.json`. The pinned run tags that head only while it is still the pull request's head and is the bot's preparation itself. A tagged candidate is never prepared again: merge it as it is, merging `main` into its branch if it conflicts, and put review fixes in the next release. If the tag step fails with `already names`, another preparation took the version first: merge the pull request that carries that tag first.
5. **Merge.** `gh pr merge <number> --merge --match-head-commit <sha>`, with the head the wait printed. Once a tag names that head, the merge can land behind `main`, and it holds no other merge. No hook refuses or holds a release merge ([ADR-0788](../../../docs/decisions/operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md)). If the hook refuses with `release_pr_behind` anyway, the installed CLI predates ADR-0788: merge after the new CLI is installed, or follow its refusal text once.
6. **Install** on every host with `lervo host upgrade --from-release v<version> --repository kimjh96/lervo --apply`, and keep the printed activation id for a rollback.
7. **Upgrade repositories** from each host's registry with `scripts/upgrade-all.sh` (under "Order across hosts").
8. **Verify.** Read each `lervo_debt` reason. On every host, first read `cliResidents` in one receipt that step 7's `scripts/upgrade-all.sh` wrote, and the `cli_resident_stale` items in `lervo application attention` ([ADR-0685](../../../docs/decisions/distribution/0685-name-residents-that-run-an-older-cli.md)). The observation covers the whole host, so every repository's receipt repeats it: report it once per host. Report each entry in `cliResidents.stale` with its running and installed versions. When `cliResidents.status` is `"unavailable"` or `unknownCount` is above 0, report those residents as unknown, not current. Then, on every host with the ADE, check which install the resident `lervo application serve` and `lervo-session-host serve` loaded (`lsof -p <pid> | grep runtimes/cli/installs/`). This covers residents started by a CLI before ADR-0685, which have no record, and `lervo-session-host`, which never writes one. A new CLI and a restarted Lervo window leave them on the old build, which then records no owner turns (2026-11-29: v0.72.0 serve under a v0.73.0 CLI). Report an old one and ask the owner when to restart it; never stop it yourself.
   - When the release adds or changes a terminal hook, check every registered repository. From the release that carries #844 ([ADR-0687 delivery](../../../docs/specifications/knowledge/knowledge-store/delivery.md)), that hook is the knowledge pre-tool hook. It turns on per repository only when a foreground `lervo upgrade --apply` applies the `terminal_integration` stage; there is no other switch. Lervo commits nothing ([ADR-0708](../../../docs/decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md)): the change stays in the working tree for you, who ran the upgrade, to commit through a pull request. For each repository:
     - its receipt lists `terminal_integration` as applied, and its notice names the paths it left in the working tree;
     - `git status --short -- .claude/settings.json .lervo/generated/terminal-hooks` shows them until your pull request carries them;
     - `.claude/settings.json` holds a `PreToolUse` group whose command ends in `--knowledge`, for example `jq '.hooks.PreToolUse[]?.hooks[]?.command | select(endswith("--knowledge"))' .claude/settings.json`;
     - `lervo event-contract status --json` shows `selectedEventSchemaVersion` 20, which records deliveries, their use, and what reached the model. Below 20, the receipt's `event_writer` stage reports `event_writer_activation_blocked`, and its blockers name the reader that held it, such as a Node or follower on an earlier release. Report that repository as delivering without records, with the reader that held it, never as recording.

     A repository where the stage was held, such as `needs_foreground_upgrade` from the host follower, still delivers owner rules with its prompts only. Report it as a hook that is not on yet, with its reason, never as on. Claude Code reads hooks when a session starts, so the hook reaches new sessions only. A session that was open before `.claude/settings.json` changed keeps its earlier hooks until it restarts.
9. **Resume.** `lervo host upgrade --follow --resume` on every host, then send teammates the tag line ("v<version> is tagged and installed").

Report to the owner in short status lines: what runs now and when it should finish. A check that could not finish, such as a timeout or an unreadable state, is reported as a failure, never as a pass.

### Hosts and their limits

- **Registries.** Each host's `repositories.json` lists its repositories: `~/Library/Application Support/Lervo/repositories.json` on macOS and `~/.local/state/lervo/repositories.json` on Linux.
- **The owner's workstation** runs only focused tests, never the full suite. Its shell may be zsh, where an unquoted `$var` never splits words: run loops and file lists through `bash -c`. An empty vitest file list runs every test, so guard computed lists.

### Expected debt that is not a bug

- `paths_uncommitted`: the team has uncommitted work, which Lervo never writes over.
- `needs_foreground_upgrade`: the host follower found a stage that would change repository bytes and wrote none (ADR-0708). Step 7's foreground upgrade applies it; commit what it leaves through a pull request.
  On a host whose follower runs under systemd and predates that release, its first pass after the release still writes: check `git status` in each repository, then commit the change through a pull request or `git restore` it.
- `not_on_base`: a repository on a feature branch, where Lervo writes no effects ([ADR-0610](../../../docs/decisions/knowledge/maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md)).
- `provider_not_admitted`: Lervo paused that provider on the host, for example at the account's usage limit (`quota`). Check `claude auth status --json` and read the `provider_pauses` table in `~/.lervo/state/knowledge-provider-admission/admission.sqlite` read-only. Lervo probes again on its own, so report the pause and its reason. The limit is shared by every session and subagent on the account, so keep adversarial reviews to the changes that need them.

### Pitfalls already paid for

- Never run `git stash` in a lervo worktree: the stash is shared, and another session keeps its work in progress there. Create worktrees under your own scratch directory.
- Create release intents only with `node scripts/release/commands/create-release-intent.mjs`, and never edit one after creating it. A summary has no double quotes. A comment-only source change still needs one.
- Before taking an ADR number, check open pull requests (`gh pr list --state open --json files`): two sessions took the same number twice, and `docs:check` does not catch it.
- Act on each wait's exit yourself; background wait-then-merge chains stalled before. GitHub Actions cost is watched: check locally first and avoid duplicate runs.

## Before a release pull request

Verify every feature pull request before opening it, so CI is a confirmation rather than the first test:

1. Finish review fixes first. On the host, run only the tests you touched and the pre-push check, `node scripts/quality/pre-push-check.mjs`, which scopes ESLint and Prettier to the change and includes typecheck, architecture, and release completion ([ADR-0718](../../../docs/decisions/operations/services/continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md)).
2. The pull request's Code quality run is the evidence for the full suite, `pnpm quality:check`, and typecheck against the supported Node minimum; do not run them whole on the host. A failure there that also fails on unmodified `main` is reported, not ignored.
3. Do not regenerate or commit `apps/cli/release-artifact-manifest.json` or `apps/cli/release-sbom.cdx.json`. CI generates them for an ordinary pull request and lists the changes in the run summary; release preparation commits them. A run checks the committed files exactly only for an unreleased CLI version or an edit to the files, and a new platform package family also fails generation ([ADR-0572](../../../docs/decisions/release/packaging/0572-commit-cli-release-metadata-only-when-a-release-is-prepared.md)). If a run reports `release_artifact_mismatch`, `release_sbom_mismatch`, or `release_artifact_platform_dependency_unexpected`, commit the files from that run's `lervo-cli-release-metadata` artifact.
4. Run `pnpm release:metadata:check`, which checks the manifest, SBOM, and release statement while the CLI version is unreleased and explains its skip otherwise, and the five distribution smokes (`smoke:built-cli`, `smoke:built-node`, `smoke:node-distribution`, `smoke:packed-cli`, `smoke:registry-publish`).
5. Get an adversarial review and re-judge each finding before fixing it.

## Wait for each release stage with the bundled script

`scripts/wait-release.sh` always exits: 0 on success, 1 on failure, 2 on timeout, and 3 when a pull request head that carries a release preparation other than the bot's CLI or ADE preparation at its tip does not contain current `main`. A failed `gh` or `git` query never counts as an empty answer: repeated failures print `gh_unavailable: <reason>` or `git_unavailable: <reason>` to stderr, the wait backs off, and a timeout ends with the last failure. Run each stage in the background and act on its exit:

1. Prepare the release inside the feature pull request as soon as it is open, when it carries release intent: `gh pr edit <number> --add-label release`, or `gh workflow run release-pull-request.yml -f pull_request=<number>`. If the label does not exist yet, create it once with `gh label create release`. The workflow adds one `chore(cli): prepare release` commit on top of current `main` and dispatches full CI for that exact commit; Code quality starts the CLI release matrix for it only after it passes (ADR-0593), so a failed preparation never pays for the macOS and Windows builds. Preparation runs on Linux when a verified darwin build of the same native inputs exists; add `-f force_macos=true` to the dispatch to compile on macOS instead. Keep the intent commit separate from it; never squash them. An ADE intent is prepared the same way with the `ade-release` label or `gh workflow run ade-release-pull-request.yml -f pull_request=<number>`; create the label once with `gh label create ade-release` if it does not exist. The workflow adds one `chore(ade): prepare release` commit by the release bot, dispatches Code quality for it, and starts no matrix ([ADR-0749](../../../docs/decisions/release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md)). When a pull request releases both, prepare the ADE first, because the CLI preparation must stay the tip.
2. `scripts/wait-release.sh pr <number>`: waits for the CLI and ADE preparation runs, then judges the current head. An ADE-prepared head waits only for its dispatched Code quality run. For a CLI-prepared head, the newest dispatched Code quality run and the newest dispatched CLI release matrix run for that exact SHA decide together, because dispatched runs are not pull request checks; the Code quality run also posts its result as the `CI verification (lervo-ci-v1)` commit status. The matrix starts only after that Code quality run passes, so a prepared head waits for both in turn. A prepared head whose Code quality passed but which has no matrix run keeps waiting: rerun its preparation, which then dispatches the matrix without a new commit. Other heads use the pull request checks, which pass only once none is pending or failed and every check the base branch requires (branch protection or a ruleset) has reported and passed, or was skipped by its condition, which GitHub also counts as passed. A cancelled check fails the head unless the `CI verification (lervo-ci-v1)` job of its own run passed, as in a pull request run that a base change cancelled ([ADR-0783](../../../docs/decisions/operations/services/continuous-integration/0783-let-a-pull-request-run-a-base-change-cancelled-give-way-to-its-hold.md)). One read of the checks decides each round. Early in a run the list holds only the checks that started, and on 2026-12-06 #1307 passed with Conventional Commits and GitGuardian before Code quality had started. Once they pass they wait until `main`'s CLI version has its `v<version>` tag, because `main` checks release metadata exactly until then. If that tag never comes because the release was abandoned, rerun release preparation (`gh workflow run release-preparation.yml`) or decide to merge from the GitHub interface. A head whose tip is the bot's `chore(cli): prepare release` is judged as it is, even behind `main`: it is tagged before it merges, and its success prints the pin command (train step 4). A head whose tip is the bot's `chore(ade): prepare release` is judged as it is too, and its success prints the ADE pin: `gh workflow run ade-release.yml --ref main -f pull_request=<number> -f head=<sha>`. Wait for that run to pass and tag `ade-v<version>` with the version in the head's `apps/ade/package.json`, then merge ([ADR-0788](../../../docs/decisions/operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md)). Any other head that carries a `chore(cli): prepare release` or `chore(ade): prepare release` commit must contain current `main`. Any other head is judged on the base it has, because main's own full check decides after the merge and the main guard marks a red `main` ([ADR-0746](../../../docs/decisions/operations/services/continuous-integration/0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md)). On exit 3, run `gh pr update-branch <number>`, then wait again: the tip is not the bot's preparation, so its intent is already consumed. An unreadable tip is read again on the next poll. Freshness and verification judge one observed head, and a head that moves during the checks is judged again. Merge, after the tag for a pinned release, with a merge commit bound to the head the script printed (`gh pr merge <number> --merge --match-head-commit <sha>`), so `main` receives exactly the head that was verified. A merge from the GitHub interface or `gh api` is not refused. An untagged release merged that way leaves `main`'s exact metadata check red until its tag step runs; that blocks no pull request, because pull requests check metadata in `generated` mode.
3. `scripts/wait-release.sh tag <version>`: the `v<version>` tag, its CLI release matrix on any event, and the published GitHub Release with its four verified assets. A pinned dispatch (train step 4) tags the candidate before it merges; otherwise release preparation tags after main CI, once no intent remains on `main`. The tag run publishes the files that the pre-merge matrix verified for the same tree, so it normally takes about two minutes; it builds on all three platforms again only when no such run exists. If that tag run fails, re-run all of its jobs (`gh run rerun <run-id>`), never only the failed ones: a rerun of `GitHub release` alone keeps the old reuse decision, which fails again once the pre-merge artifact has expired.

Use `scripts/wait-release.sh release-pr` only on the fallback path, when intent reached `main` unprepared. Release preparation then opens `lervo/release-cli` and dispatches candidate CI for that exact commit. The wait judges the candidate as it is, even when `main` moved after it was prepared. Tag it before the merge (train step 4), then merge it. The pull-request-triggered runs on that branch show `action_required` without jobs; that is expected.

Never write an ad hoc polling loop for these stages; earlier loops missed a finished stage by filtering the wrong event.

## Let every host follow releases

Once a host's installed CLI has `lervo host upgrade --follow` ([ADR-0575](../../../docs/decisions/distribution/0575-follow-published-releases-on-every-host.md)), that host needs no deploy step for its CLI and repositories. Enable the follower once on every host, Mac and WSL alike:

1. `lervo host upgrade --follow --service install --json` shows the plan; fix any blocker it names. Run it from the owner's normal shell: the service keeps that shell's `PATH` for `gh`, `pnpm`, `git`, and providers. The follower follows the repository this host last installed from with `lervo host upgrade --from-release`, which the activation journal records. If the plan reports `host_follow_repository_unknown`, the host never installed that way: add `--repository kimjh96/lervo` to this step and the next one.
2. `lervo host upgrade --follow --service install --apply` installs and starts the `host-follow` user service (`lervo-host-follow.service` or `com.lervo.host.follow`). Its first cycle runs `lervo upgrade` on every registered repository.
3. `lervo host upgrade --follow --status` shows the last check, the last outcome, failed tags, the last repository pass, and whether the service definition is current.
4. When `--status` reports `definition_outdated`, the installed service differs from what the active CLI renders, as after [ADR-0577](../../../docs/decisions/distribution/0577-keep-the-upgrade-exclusion-through-event-loop-stalls.md). Rerun step 2 only when `--status` shows no `in flight` line and `pgrep -fl 'upgrade --root'` finds no repository pass running, because replacing the service stops the follower and its running `lervo upgrade`. The follower never replaces its own service. `node_changed` needs no reinstall: only the checking shell's Node differs from the service's.

Within about 6 minutes of publication, each follower installs the newest published release through the verified `--from-release` path. It then upgrades every registered repository, and restarts itself on the new CLI. A failed health gate or Node readiness rolls that host back by activation id and marks the tag failed there. Hold one host with `--follow --pause` or `--follow --pin v<version>`, and release it with `--follow --resume`. To retry a failed tag, run `lervo host upgrade --from-release <tag> --repository kimjh96/lervo --apply` on that host.

After publication, check `--follow --status` on every host and report it like a manual deployment. Repositories that the pass reports as `blocked` or `failed` still need the actor named under "Report". The steps below remain the fallback for a host without the follower and a paused host.

## Preconditions

1. The release tag `v<version>` exists, and the CLI release matrix and GitHub Release for that tag succeeded. The release carries `lervo-cli-<version>.tgz`, `release-artifact-manifest.json`, `release-sbom.cdx.json`, and `release-subjects.json`.
2. No open Lervo pull request is meant for this release.
3. Resolve hosts from `.lervo/environment-targets/` with `lervo environment query --target <target-id> --json`. Every host with a registered repository is in scope; since ADR-0694 that is the owner's Mac.

## Build the artifacts once, from the tag commit

1. Create a clean worktree at the tag commit, then install, build, and run `pnpm release:manifest:check` and `pnpm release:sbom:check`.
2. Download the verified CLI files into a release directory named for the version and short commit: `gh release download v<version> --dir <release-dir>`. From the tag worktree, run `node scripts/release/commands/cli-release-subjects.mjs verify <release-dir> --expected-tag v<version>`, and use the tarball only after it passes. These are the exact bytes the matrix verified, darwin native files included, so no host packs the CLI. Only for a release without these assets, pack with `packCliArtifact(<release-dir>, <version>)` from `scripts/distribution/lib/packed-cli-artifact.mjs` and keep the tarball, `apps/cli/release-artifact-manifest.json`, and `apps/cli/release-sbom.cdx.json` together.
3. Copy the release directory to every other host and compare SHA-256 values before use.

## Readers before writers

When a release starts writing a field that older readers reject, ship the reader release first. Deploy the writer only after every host and every registered Node run the reader release.

A release that raises the event writer target, such as 0.77.0 to schema 20 (ADR-0692), is its own writer. Followers install a public release and run `lervo upgrade` at once. A repository whose registered Node has not moved yet holds with `event_writer_activation_blocked`; run `lervo upgrade` there again once its Node runs the release. Before deploying, record each repository's `selectedEventSchemaVersion`. A repository at 1 has no saved coordinate to roll back to.

Rollback after a raised target: once any repository writes 20, the rollback floor is 0.77.0, because a 0.76.0 reader refuses that history. Never run `lervo event-contract rollback`: it drops the writer to 1, and the host resident activates 20 again over the backup. Follow ADR-0692's "Rollback". Each repository takes one of three paths. A writer-1 repository is one whose `schema-20/backup.json` shows `coordinate: absent`.

To stop writing 17 through 20 and stay on 0.77.x (writer 16 or later before the deployment only):

1. Copy `schema-20/` out of `.lervo/data`.
2. Run `lervo host upgrade --follow --pause`.
3. Restore the backup's `event-contract.json`, which selects 16.
4. Restart the host resident and every long-running Lervo process, then check that `lervo event-contract status --json` selects 16.

To go below 0.77.0 from a repository that had writer 16 or later:

1. Take the four steps above.
2. Replace `events.sqlite` from the `schema-20/` copy.
3. Move the host's knowledge store directory aside.
4. Lower the CLI last with `lervo host upgrade --rollback <activation-id> --apply`.

A writer-1 repository has no saved coordinate, so it cannot stay on 0.77.x with writing stopped. Only on a local-only checkout does a resident restarted before the CLI goes down activate 20 again. A Node-served checkout's resident holds instead with `event_writer_distributed_activation_required`, but its Node keeps writing at the version it opened, so stop it as well. Its only path:

1. Run `lervo host upgrade --follow --pause`, and stop the knowledge resident that serves the repository before anything else. A checkout without a Node is served by the host resident: `launchctl bootout gui/$(id -u)/com.lervo.knowledge.host` on macOS, or `systemctl --user stop lervo-knowledge-host.service` where that unit exists. A checkout with a Node runs its knowledge worker inside the Node's unit: `launchctl bootout gui/$(id -u)/com.lervo.node.<id>`, or `systemctl --user stop lervo-node-<id>.service`. Find the unit with `launchctl list | grep lervo` or `systemctl --user list-units 'lervo-node-*'`, and match it to the repository by the worker process's cgroup or launchd label before stopping it. Stopping a Node unit stops that whole Node until step 4.
2. Replace `events.sqlite` from the `schema-20/` copy, and remove `.lervo/data/event-contract.json`.
3. Move the host's knowledge store directory aside.
4. Lower the CLI last, as above. Then start the same unit again: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist` on macOS, because `bootout` removed its registration. On a local-only checkout, 0.76.0's resident then activates its own target, 16. A Node-served checkout's resident never activates a writer, so run `lervo upgrade` there, or resume the follower with `lervo host upgrade --follow --resume`, to reach 16.

## Order across hosts

Readers update before writers, because `lervo upgrade` activates new event schema versions only after every configured reader supports them.

1. **Global CLI on every host.**
   - Use `lervo host upgrade` ([ADR-0571](../../../docs/decisions/distribution/0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md)) only when the installed CLI has it and `lervo host upgrade --from-release v<version> --repository kimjh96/lervo --json` (the plan) succeeds; until the first ADR-0569 release passes that plan, use the three manual steps below. After a successful plan, run the same command with `--apply` on each host and keep its output as `<release-dir>/<host>-host-upgrade.json`. It verifies the release assets, installs side by side, switches both links, runs `lervo --version` and a `node --check` parse check of `lervo-node` (not runtime health), and prints the activation id. Fix any PATH warning in the plan first. Roll back with `lervo host upgrade --rollback <activation-id> --apply`.
   - Install the tarball side by side in a new versioned directory, using the previous install's `package.json` dependency set with `@lervo/cli` pointing at the new tarball. The `file:` path must be the tarball's absolute path; check it with `grep -o 'file:[^"]*' package.json` before installing, because a shell-expanded home directory has been doubled before.
   - Atomically relink `lervo` and `lervo-node` to the new `dist/bin.js` and `dist/node-runtime.js`.
   - Record the previous and new targets in `<host>-global-cli-activation.json` in the release directory.
2. **Registered repositories on every host.**
   - Read each host's registry (`repositories.json` in the Lervo state directory), not a remembered list.
   - Run `scripts/upgrade-all.sh <release-dir>/<host>-upgrade-receipts` on each host; it implements the steps below.
   - For each repository, run `lervo upgrade --json`, then `lervo upgrade --apply --json`, and repeat until the status is `current` or `lervo_debt`. `--apply` plans again inside the exclusive window, so a background cycle cannot make it stale. No stage takes an approval (ADR-0561).
   - `lervo_debt` means Lervo holds a stage itself, for example a reviewed plan whose cross-check disagreed or had no admitted provider. Report it with its reason; it is not owner work.
   - Each receipt's `notices` name what changed and the one command that undoes it. Keep receipts under `<release-dir>/<host>-upgrade-receipts/`.
   - Never commit generated outputs into an owner's working branch. Report which repositories have uncommitted generated changes.
3. **Services and policy.**
   - Confirm the knowledge host service on each host runs the new CLI and is not burning CPU.
   - Keep delegation provider order identical across hosts.

## Report

Report each host and repository with its final status and every receipt notice with its undo command. Name any stage still blocked by repository content, such as a lint error, and say which actor resolves it. Name any Lervo debt with its reason. A blocked content stage is not a reason to skip the other repositories or hosts.
