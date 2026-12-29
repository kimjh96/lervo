# Deploy a Lervo release across the fleet

This runbook records the procedure in `.agents/skills/deploy-lervo-release/SKILL.md`. It does not establish that a release, deployment, smoke test, or publication occurred. Unless the owner specifies an exception, deployment includes the global CLI, registered repositories, and knowledge host services on every host. Since [ADR-0694](../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) that host is the owner's Mac; no Hub is deployed.

## Verify and prepare the release

Before opening a feature pull request:

1. Finish review fixes. On the host, run only the tests you touched and the pre-push check, `node scripts/quality/pre-push-check.mjs`, which scopes ESLint and Prettier to the change and includes typecheck, architecture, and release completion ([ADR-0718](../decisions/operations/services/continuous-integration/0718-merge-only-up-to-date-pull-requests-and-keep-actions-api-headroom-for-releases.md)).
2. The pull request's Code quality run is the evidence for the full suite, `pnpm quality:check`, and minimum-supported-Node typecheck; do not run them whole on the host. Report failures there that also reproduce on unmodified `main`.
3. Do not regenerate or commit the CLI release manifest or SBOM. CI generates them for an ordinary pull request, and release preparation commits them. A run checks the committed files exactly only for an unreleased CLI version or an edit to the files, and a new platform package family fails generation. On such a failure, commit the files from the run's `lervo-cli-release-metadata` artifact ([ADR-0572](../decisions/release/packaging/0572-commit-cli-release-metadata-only-when-a-release-is-prepared.md)).
4. Run `pnpm release:metadata:check` and all five distribution smokes. The metadata check runs the manifest, SBOM, and release statement checks while the CLI version is unreleased and explains its skip otherwise. The smokes are `smoke:built-cli`, `smoke:built-node`, `smoke:node-distribution`, `smoke:packed-cli`, and `smoke:registry-publish`.
5. Obtain an adversarial review and assess each finding before applying fixes.

Follow [CLI version and release management](cli-version-management.md) for release intent and authority boundaries. Prepare a feature pull request carrying intent by adding the `release` label or dispatching `release-pull-request.yml` with `pull_request=<number>`. Create the label once if absent. Keep the intent and preparation commits separate; do not squash them. Preparation starts Code quality and the CLI release matrix for the prepared commit together (ADR-1098). Preparation runs on Linux when a verified darwin build of the same native inputs exists; dispatch with `force_macos=true` to compile on macOS instead.

## Wait for exact release evidence

Use `scripts/wait-release.sh` in the background and inspect its exit status: 0 means success, 1 failure, 2 timeout, and 3 stale: a pull request head that carries a release preparation, other than the bot's CLI preparation at its tip, but does not contain current `main`. Repeated `gh` or `git` failures appear on stderr as `gh_unavailable` or `git_unavailable`, and a timeout names the last one. Do not replace it with an ad hoc polling loop.

- `scripts/wait-release.sh pr <number>` waits for the CLI preparation run and judges the observed head. A CLI-prepared head requires its newest exact-SHA dispatched Code quality run and CLI release matrix run, and an ADE-prepared head only that Code quality run ([ADR-0749](../decisions/release/packaging/0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md), [ADR-0803](../decisions/release/packaging/0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md)); the Code quality run posts `CI verification (lervo-ci-v1)` as a commit status. A prepared head with no matrix dispatch keeps waiting until preparation is rerun. Other heads use pull request checks and, once passed, wait for the `v<version>` tag of `main`'s CLI version. An unprepared head that carries release intent is judged the same way, because its checks ran the tests ([ADR-0690](../decisions/release/packaging/0690-run-full-tests-on-pull-requests-that-carry-release-intent.md)). Moving heads are judged again.
- A head whose tip is the bot's CLI preparation is judged as it is, even behind `main`, and its success prints the pin command: once its review approves that head, tag it before it merges with `gh workflow run release-preparation.yml --ref main -f pull_request=<number> -f head=<sha>` and `wait-release.sh tag <version>` ([ADR-0767](../decisions/operations/services/continuous-integration/0767-tag-a-pinned-release-candidate-before-it-merges-and-never-hold-main.md)). A head whose tip is the bot's ADE preparation is judged as it is too, and its success prints `gh workflow run ade-release.yml --ref main -f pull_request=<number> -f head=<sha>`, which tags `ade-v<version>` before the merge ([ADR-0788](../decisions/operations/services/continuous-integration/0788-tag-the-ade-release-before-it-merges-and-drop-the-merge-command-hooks.md)). Any other head is judged on the base it has; main's own full check decides after the merge ([ADR-0746](../decisions/operations/services/continuous-integration/0746-wait-for-current-main-only-on-pull-requests-that-carry-a-release.md)). On exit 3, run `gh pr update-branch <number>`, then wait again.
- Merge using `gh pr merge <number> --merge --match-head-commit <sha>`, binding the merge to the head printed by the script, after the tag for a CLI release. Nobody holds other merges meanwhile.
- `scripts/wait-release.sh tag <version>` waits for the tag, its CLI release matrix on any event, and the published GitHub Release with the tarball, manifest, SBOM, and `release-subjects.json` attached. If the tag's matrix run fails, re-run all of its jobs (`gh run rerun <run-id>`), not only the failed ones, so its reuse plan is decided again.

Use `scripts/wait-release.sh release-pr` only when intent reached `main` unprepared. The fallback creates `lervo/release-cli` and dispatches candidate verification. Preparation keeps an open candidate while `main` moves, and the wait judges it as it is, by its newest dispatched runs. On success, tag it with the pinned dispatch and merge it, as above; commits merged after its preparation go into the next release. Pull-request-triggered runs on that branch may show `action_required` without jobs; verification comes from the dispatch.

## Follow releases on every host

A host whose installed CLI provides `lervo host upgrade --follow` ([ADR-0575](../decisions/distribution/0575-follow-published-releases-on-every-host.md)) needs no deploy step for its CLI and registered repositories. Enable it once on every host from the owner's normal shell. `lervo host upgrade --follow --service install --json` shows the plan, and the same command with `--apply` installs and starts the `host-follow` user service. It follows the repository the host last installed from through `lervo host upgrade --from-release`; on a host without such an install the plan reports `host_follow_repository_unknown`, and both commands need `--repository <owner/name>` once. The service keeps that shell's `PATH`, and its first cycle upgrades every registered repository.

Each follower polls GitHub Releases every 5 minutes with ±20% jitter. It installs only the newest published release through the verified `--from-release` path, upgrades every registered repository, and restarts itself on the new CLI. A failed health gate or Node readiness rolls that host back by activation id and marks the tag failed there. When the previous CLI refuses a registered repository or does not answer, the follower keeps the failed release active and reports `rollback_held` ([ADR-0897](../decisions/distribution/host-follower/0897-ask-the-previous-cli-before-an-automatic-rollback.md)). `--follow --pause`, `--follow --pin v<version>`, and `--follow --resume` hold or release one host. `--follow --status` reports the last check, outcome, failed tags, repository pass, and service definition; the [host release follower contract](host-release-follower.md) defines them. When it reports `definition_outdated`, rerun `--service install --apply` while no pass is in flight ([ADR-0577](../decisions/distribution/0577-keep-the-upgrade-exclusion-through-event-loop-stalls.md)). The steps below remain the fallback for hosts without the follower and paused hosts.

## Establish deployment scope

Require the `v<version>` tag, successful tag-bound CLI release matrix, and GitHub Release with its four verified assets. Confirm that no open Lervo pull request is intended for this release.

Resolve hosts from `.lervo/environment-targets/` and refresh each with `lervo environment query --target <target-id> --json`. Include every host with a registered repository.

## Build and transfer exact artifacts

1. Create a clean worktree at the tag commit. Install dependencies, build, and run `pnpm release:manifest:check` and `pnpm release:sbom:check`.
2. Download the verified CLI files with `gh release download v<version> --dir <release-dir>`, using a directory named for the version and short commit. From the tag worktree, run `node scripts/release/commands/cli-release-subjects.mjs verify <release-dir> --expected-tag v<version>` and use the tarball only after it passes. These are the bytes the matrix verified, darwin native files included. Only for a release without these assets, use `packCliArtifact(<release-dir>, <version>)` from `scripts/distribution/lib/packed-cli-artifact.mjs` and keep the tarball, `apps/cli/release-artifact-manifest.json`, and `apps/cli/release-sbom.cdx.json` together.
3. Copy the release directory to the other hosts and compare SHA-256 values before use.

## Deploy readers before writers

When a release starts writing a field that older readers reject, ship the reader release first. Deploy the writer only after every host and every registered Node run the reader release.

### Global CLI on every host

Use `lervo host upgrade` ([ADR-0571](../decisions/distribution/0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md)) only when the installed CLI provides it and its plan, `lervo host upgrade --from-release v<version> --repository <owner/name> --json`, succeeds. Until the first ADR-0569 release passes that plan, use the manual steps below. Then run the same command with `--apply` on each host and keep its output in the release directory. It verifies the published assets against the tag, installs side by side, switches `lervo` and `lervo-node`, runs `lervo --version` and a `node --check` parse check of `lervo-node` (not a runtime health check), and records an activation id; `lervo host upgrade --rollback <activation-id> --apply` restores the replaced links. Resolve a PATH-shadowing warning from the plan before applying.

Install side by side in a new versioned directory. Preserve the previous installation's `package.json` dependency set and point `@lervo/cli` at the new tarball using an absolute `file:` path. Inspect that path before installation; the source records a prior doubled-home-directory expansion error.

Atomically relink `lervo` and `lervo-node` to the new `dist/bin.js` and `dist/node-runtime.js`. Record previous and new targets in `<host>-global-cli-activation.json` inside the release directory.

### Every registered repository

Read each host's current `repositories.json` from its Lervo state directory. Run `scripts/upgrade-all.sh <release-dir>/<host>-upgrade-receipts` on each host.

For each repository, the script runs `lervo upgrade --json`, then `lervo upgrade --apply --json`, for at most five rounds, until the status is `current` or `lervo_debt`. `--apply` plans again inside the exclusive window, so no plan ID or approval is passed (ADR-0561). `lervo_debt` means Lervo holds a stage itself; report it with its reason, not as owner work. The script exits 1 when any repository ends in another status. Each receipt's `notices` name what changed and the command that undoes it. Retain receipts under the host's release receipt directory.

Never commit generated outputs into the owner's working branch. Report repositories with uncommitted generated changes. A blocked content stage does not justify skipping other repositories or hosts.

### Services and policy

Confirm that each knowledge host service runs the new CLI without excessive CPU use. Keep delegation provider order identical across hosts. Reader compatibility must precede writer activation; service status alone does not prove runtime readiness.

The ADE's resident `lervo application serve` and `lervo-session-host serve` keep the CLI they started with: installing a new CLI and restarting the Lervo window leave them running, so they can deliver room messages and record owner turns with an older build. On every host, `lervo upgrade` lists each live CLI resident that runs another version than the installed CLI under `cliResidents`, and `lervo application attention` shows one `cli_resident_stale` item for each ([ADR-0685](../decisions/distribution/0685-name-residents-that-run-an-older-cli.md)). The observation covers the whole host and every repository's receipt repeats it, so report it once per host. Report each stale resident with both versions. When `cliResidents.status` is `"unavailable"` or `unknownCount` is above 0, report those residents as unknown, not current. A resident started before ADR-0685 has no record, and `lervo-session-host` never writes one, so on every host with the ADE also find the install each one loaded (`lsof -p <pid> | grep runtimes/cli/installs/`) and report any that still run an older version. They host the owner's working agents, so never stop them; ask the owner when to restart them.

### The ADE app on this Mac

`pnpm --filter @lervo/ade bundle --bundles app` builds `Lervo.app` on the Mac that installs it. `apps/ade/scripts/bundle-app.mjs` signs it with one stable code-signing identity: `LERVO_ADE_SIGNING_IDENTITY` when set, otherwise the Mac's single valid identity in `security find-identity -v -p codesigning`. An ad-hoc signature changes with every build, so macOS took each update for a new app and dropped its Screen Recording grant, though System Settings still showed it on (`pli_cb63ebc4`). With a certificate, the designated requirement names the identifier `dev.lervo.ade` and the certificate, so it stays the same across updates.

- **Build for installing with `LERVO_ADE_REQUIRE_SIGNING=1`.** The build then fails with `ade_signing_identity_required` instead of signing ad hoc, for example once a second code-signing identity is in the keychain and none is named.
- **Check before installing.** `codesign -dvv` on the built app shows `Authority=` with the identity, not `Signature=adhoc`. The build prints which identity it used. With no identity, or several and none named, it signs ad hoc and says that Screen Recording will be asked again.
- **Install with `pnpm --filter @lervo/ade install:app ade-v<version>`.** ADE 0.26.2 first reached `/Applications` as a bundle built by hand in a development worktree: its interface was not the tag's build, and no real-app check ran (`pli_770246de`). `apps/ade/scripts/install-app.mjs`, with its steps in `apps/ade/scripts/install-steps.mjs`, now takes only an `ade-v` tag that origin has, and holds the shared build cache's lock throughout. It then:
  1. Adds a detached worktree at the tag's commit and refuses unless it is that commit with no changes, before and after building.
  2. Installs dependencies from the lockfile and runs `check:real-app` (`apps/ade/scripts/check-real-app.mjs`) there. A failed check ends the install with `ade_install_gate_failed`, before anything is bundled or copied. It opens a long conversation in light and in dark, then lets a long reply grow in it and holds the window's memory to a ceiling (pli_2e6bc861). The check needs no free part of the screen: its windows open behind the app in use and draw while covered (pli_38cafb8e). The check runs from the tag's tree, so a tag older than this code still needs its window in sight.
  3. Bundles with `LERVO_ADE_REQUIRE_SIGNING=1`, verifies the signature, and refuses a bundle whose `CFBundleShortVersionString` is not the tag's version.
  4. Copies the bundle beside `/Applications/Lervo.app` and verifies the copy. Any failure up to the swap removes the copy.
  5. Renames the installed app straight to `releases/ade-<version>/replaced-Lervo.app-<stamp>`, which is the undo, then renames the copy into its place. The release directory must be on the volume of `/Applications`; when it is not, the first rename refuses with `ade_install_keep_failed` and nothing has moved. When the second rename fails, the old app is renamed back.
  6. Removes the replaced apps of earlier installs from every `releases/ade-*` directory, so only the newest stays; each is about 19 MB, and 24 had piled up (pli_f4c19a7b). One that cannot be removed is printed as `ade_install_replaced_kept` with its path and reason, and does not stop the install.
  7. Writes `installed-<stamp>.json` in the release directory with the tag, its commit, the check's last lines, the SHA-256 of each executable, and what step 6 removed or could not (`earlierReplaced`).

  Every refusal prints its code and what `/Applications/Lervo.app` is then. Up to the swap, and when a first install cannot take its place, it is unchanged. When only the record cannot be written (`ade_install_record_failed`), it is the tag's build. When the swap and the way back both fail (`ade_install_restore_failed`), it is missing, and the message names where the old app is. Any other error says to check the app. An open Lervo window keeps its build until it restarts, and its sidebar offers Restart.

- **Check after installing.** From an agent session under the app, `screencapture -x <file>` writes an image without a new grant, and the image shows another app's window. Without the grant, macOS still writes an image, with the desktop alone, so an image by itself proves nothing.
- **Renewing the certificate.** The designated requirement names the certificate's common name. A renewed certificate with the same name keeps the grant; one with another name or team drops it once, and the owner grants Screen Recording again after that install.

## Report the observed result

Report every host and repository with its final status, retained receipts, every receipt notice with its undo command, remaining blockers, any Lervo debt with its reason, and the actor responsible for resolving each blocker. Distinguish completed operations from pending verification. Tag creation and GitHub Release availability do not establish npm publication authority or publication success.
