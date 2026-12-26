# ADR-0615: Version the ADE apart from the CLI

Status: `accepted`
Decision date: 2026-11-23
Amends: [ADR-0221](0221-reviewed-cli-release-preparation.md) (ADE intents in `.changes/ade/`), [ADR-0613](../../execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md) (the ADE keeps versions and release notes before S3 distributes it)
Amended by: [ADR-0630](0630-publish-ade-release-notes-before-s3.md) (ADE releases publish their notes on GitHub before S3), [ADR-0712](../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md) (the ADE tag names the commit that prepared the release, not the pushed head), [ADR-0749](0749-prepare-the-ade-release-inside-its-pull-request-as-the-release-bot.md) (a labelled or dispatched workflow prepares the ADE release inside the feature pull request as `lervo-release[bot]`), [ADR-0803](0803-open-the-ade-release-pull-request-from-main-like-the-cli-candidate.md) (the bot opens one ADE release pull request from the ADE intents pending on `main`)

## Context

The Lervo ADE has three parts that ship together: the React interface, the Tauri shell, and the Rust session host. Every manifest of these parts says `0.1.0`, and nothing records what changed between builds. ADR-0613 leaves distribution (S3) until S1 completes, and nothing so far decided when versions would start. On 2026-11-23 the owner asked for ADE versions and release notes like the CLI's.

The release tooling serves only the CLI:

- `.changes/config.json` names `@lervo/cli` as its sole public package. Every intent carries `package: "@lervo/cli"`, which its ID's digest covers.
- Workflows and scripts find a pending CLI intent by listing `.changes/*.yaml` or `.changes/relint_*.yaml`. This applies to release preparation, the release pull request, the CI verification plan, candidate reconciliation, and the release CI check.
- Release preparation, the completion check, and the release matrix read every intent as a CLI intent.
- CLI tags are `v<major>.<minor>.<patch>`. Several mechanisms key on the `v` prefix:
  - the release matrix (`startsWith(github.ref_name, 'v')`);
  - attested-CLI reuse ([ADR-0614](0614-sign-the-verified-release-subjects.md));
  - the tag wait in the release runbook;
  - the host follower.
- The host follower ([ADR-0575](../../distribution/0575-follow-published-releases-on-every-host.md)) reads the newest 30 GitHub Releases of the repository. It installs the newest published one whose tag matches `^v(\d+)\.(\d+)\.(\d+)$`.

The ADE and the core are separate processes, often from different releases. The session-host protocol negotiates its version in the handshake. On the core link, the core advertises the application commands it answers ([the ADE core link](../../../specifications/execution/product-surfaces/ade-core-link.md)).

## Decision

### One ADE version

- **One version for three parts.** The interface, the shell, and the session host share one version.
  - `apps/ade/package.json` holds it.
  - Preparation writes it to `apps/ade/src-tauri/tauri.conf.json`, to the Cargo workspace's `[workspace.package]` version, and to the entries in `apps/ade/Cargo.lock` of the crates that inherit it.
  - A check fails when any of them differ.
- **Only programs carry the version.** The shell and the session host, the crates with a `src/main.rs`, inherit the workspace version. A library crate is linked into them and is never shipped alone, so its manifest names no version, and Cargo records it as `0.0.0`.
  - The check refuses a library that names a version and a program that does not inherit it.
  - Until 2026-12-24 every crate inherited the version. A release candidate stays while `main` moves ([ADR-0712](../../operations/services/continuous-integration/0712-release-from-a-verified-commit-and-never-cancel-a-main-check.md)), so a library that landed after the preparation kept the previous version in `Cargo.lock` when the candidate merged. The ADE checks on `main` then failed with `ade_version_mismatch`: #2180 added a crate, and #2182 merged after it.
- **The version policy is the CLI's.** Before 1.0, `patch` increments the patch number, and `minor` and `major` increment the minor number.

### ADE intents in their own directory

- **The directory.** An ADE intent is a release intent with `package: "@lervo/ade"` in `.changes/ade/`. The intent format stays v1, and the package field and its digest work as they do for the CLI.
- **Why a directory.** Every listing of `.changes/*.yaml` and `.changes/relint_*.yaml` reads one directory level. A CLI intent stays a CLI intent, existing intents and branches keep their meaning, and no CLI workflow or script sees an ADE intent, so none of them changes.
- **Creating an intent.** `pnpm release:intent:create --target ade` writes an ADE intent. Without `--target`, the command writes a CLI intent as before, and its existing flags and output stay unchanged.
- **When an ADE intent is needed.** A pull request needs one when it changes the ADE's behavior: the interface, the shell, the session host, or a contract package as the ADE bundles it. Tests, documentation, and internal refactors outside those closures are exempt, as for the CLI. A Rust module's `tests.rs` beside its source is a test.
- **How the need is checked.** `pnpm release:ade:intent:check --base <base>` fails with `missing_ade_release_intent` when the compared range changes a file the ADE build reads and carries no ADE intent. The ADE build reads `apps/ade/src/`, `apps/ade/public/`, `apps/ade/index.html`, `apps/ade/vite.config.ts`, the ADE's `package.json`, `Cargo.toml`, and `Cargo.lock`, every member of its Cargo workspace, and every workspace package in its `dependencies` or `devDependencies` with those packages' run-time dependencies. A whole package counts, because the session host compiles a contract package's `generated/` schemas into itself. The range carries an intent when it adds one that is still pending in `.changes/ade/`, or when ADE preparation in it consumed one; an intent deleted without a release note withdraws it. Code quality runs the check on every pull request against its tested base and on every `main` push against the previous head, and the pre-push check runs it against the branch's base. It is a separate command from `pnpm release:completion:check`, because CLI preparation runs that one and must never stop on an ADE intent. Until pli_62a6bf82 nothing ran it: #1717 and #1727 changed ADE behavior without an ADE intent.
- **Both targets.** A pull request that changes both the CLI and the ADE carries one intent for each.

### Separate preparation

- **Separate paths.** CLI preparation, the CLI completion check, and the release matrix ignore ADE intents, because they read only `.changes/`. ADE preparation ignores CLI intents. A pending ADE intent never stales or blocks a CLI preparation.
- **What ADE preparation does.** It works as [ADR-0564](../../operations/services/0564-prepare-the-release-inside-the-feature-pull-request.md) describes for the CLI, inside the feature pull request:
  - it consumes the ADE intents;
  - it writes the next version to every ADE manifest;
  - it replaces `.changes/ade/current-release.md` with the release notes.
- **Release notes.** They state the minimum Lervo CLI version the release needs, which `engines.lervo` in `apps/ade/package.json` names as `>=<version>`, and they follow `writing_en-human`. A change that starts to rely on a newer core feature raises it.
- **The preparation commit.** ADE preparation commits with its own subject, `chore(ade): prepare release`. The release wait and the rule against pushing on top of a preparation commit recognize it as they recognize the CLI's.
- **Tags.** After the merge, an exact plan tags the prepared revision `ade-v<major>.<minor>.<patch>`. Nothing that keys on the `v` prefix matches it, so no CLI workflow starts.
- **Merges after a CLI release.** On 2026-11-23 an ADE-only merge landed a minute after a prepared CLI merge. It cancelled the CLI merge's main CI, and the CLI tag plan ran as skipped. Until the CLI tag plan tolerates a later merge, nothing merges to `main` between a prepared CLI merge and its `v` tag. ADE preparation must not repeat the problem: a CLI tag plan must never be skipped because an ADE merge followed it.

### No GitHub Release before S3

- **No release before S3.** The ADE creates no GitHub Release until S3 distributes signed bundles. Git tags and the release-note history in Git hold the history until then.
- **Conditions for S3.** S3 may publish ADE releases only after all of the following hold:
  - every ADE release is created without the "Latest" mark, so the CLI release stays the repository's latest;
  - the host follower selects releases by tag pattern, which it already does;
  - the follower's release listing cannot lose the newest CLI release behind ADE releases, for example by listing CLI tags explicitly instead of the newest 30 releases;
  - tests prove the selection with ADE releases among the newest entries for `lervo host upgrade --follow`, `--from-release`, and every other release lookup of `lervo host upgrade`.

### Compatibility at run time

The ADE never assumes a core version:

- It reads the core's advertised commands.
- It falls back to the base commands for a core that advertises none.
- It tells the user when the installed Lervo is older than the app needs.

## Consequences

- ADE changes gain a release record from their first prepared release, before anyone installs a bundle.
- Release tooling learns a second directory. The shared intent library reads one directory per version line, and only ADE tooling reads `.changes/ade/`. CLI workflows and scripts stay as they are.
- A pull request that changes both targets carries two intents and runs two preparations. The two version lines move independently.
- The first prepared ADE release will be `0.2.0`, since the ADE has gained the native conversation, the CLI conversation, and transcript sync since `0.1.0`.

## Verification

- Release-script tests cover:
  - an ADE intent in `.changes/ade/` that CLI loading, preparation, and the completion check never see;
  - CLI preparation and the completion check ignoring ADE intents;
  - ADE preparation ignoring CLI intents and writing every ADE manifest;
  - the `ade-v` tag plan.
- A contract check fails when the ADE manifests disagree on the version.
- `scripts/release/test/ade-release-intent-check.test.mjs` refuses an interface, shell, session host, Cargo lock, bundled contract, generated schema, or bundled dependency change without an ADE intent; accepts a pending ADE intent from the range and a preparation that consumed one; counts neither a CLI intent, an intent pending before the range, nor a withdrawn one; and needs no intent for tests, harnesses, scripts, documentation, or packages the ADE does not bundle.
- Every test under `scripts/release` runs locally before a release-script change is pushed, because a failed preparation costs a full CI cycle.
- Before S3 publishes an ADE release, tests list ADE releases among the newest entries and still select the newest CLI release for following, `--from-release`, and every other release lookup of `lervo host upgrade`.
- A test merges an ADE-only commit right after a prepared CLI commit and still gets the CLI tag.
