# Hub removal: dependency list

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Decision: [ADR-0694](0694-retire-the-hub-and-work-on-one-mac.md), step 7

This list says what to do with everything that depends on the Hub. It starts from the step 1 list Sena posted on [#921](https://github.com/kimjh96/lervo/pull/921#issuecomment-7338934477) and [corrected](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339018775). Every code row was checked again. The Mac and WSL rows are Sena's reports, not checked here.

## The short version

- **9 packages are Hub only.** They are 214 files and 30,106 lines, counting every tracked file.
- **7 more packages only serve commands that come from the Hub.** They are 86 files and 8,957 lines. Sena's list and the first scan did not mark them for removal.
- **The hard part is not deleting. It is the Node.** Today a Node cannot start without a Hub.
- **Nobody removes code yet.** Orin must accept this list, and Sena must report on #921 that the Hub is stopped.
- **lervo and argo both still use the Hub.** The Hub may stop only after both are detached.
- **One command must ship before that**, for argo. See D1.

## Files

| File                                                             | Rows                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| [Packages to remove whole](hub-removal/packages.md)              | 9 Hub packages and 7 command packages                      |
| [Packages that keep a local part](hub-removal/mixed-packages.md) | `sync`, `sync-contract`, `conversation-control` and others |
| [Schemas](hub-removal/schemas.md)                                | `packages/schemas`                                         |
| [The Node](hub-removal/node.md)                                  | `apps/node-runtime`                                        |
| [The CLI and the ADE](hub-removal/cli-and-ade.md)                | `apps/cli`, `packages/project`, `apps/ade`                 |
| [The knowledge runtime](hub-removal/knowledge-runtime.md)        | `packages/repository-knowledge-runtime`                    |
| [Build and release](hub-removal/build.md)                        | Scripts, CI, baselines, skill                              |
| [Documents](hub-removal/documents.md)                            | Specifications, guides, roadmap                            |
| [Saved settings](hub-removal/saved-settings.md)                  | Files on disk, the Mac and WSL                             |
| [Upgrade from 0.80.0](hub-removal/upgrade.md)                    | lervo, argo, and the proof                                 |

## How to read a row

**Decision** is one of:

- **Remove**: the file or package goes.
- **Change**: it stays, without its Hub part.
- **Keep**: it stays as it is.

**Undo** is a code:

| Code | Meaning                                                                      |
| ---- | ---------------------------------------------------------------------------- |
| U1   | Revert the removal commits. No saved data is involved                        |
| U2   | Revert, and the saved data still works because nothing deleted or rewrote it |
| U3   | Restore from the backup the step makes                                       |

**Proof** is a code:

| Code | What proves it                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1   | The new CI check finds no removed package name (see "CI check")                                                                                        |
| P2   | `pnpm typecheck` and `pnpm build` pass with the package gone                                                                                           |
| P3   | A test starts the real entry point with old Hub settings that point at a local test server. The server must get zero requests                          |
| P4   | A test reads files and events saved by 0.80.0                                                                                                          |
| P5   | The built CLI and Node contain none of the Hub routes: `v1/sync/projects`, `v1/commands/projects`, `v1/policy/projects`, `v1/runtime-changes/projects` |

## Decisions for Orin to check

|     | Decision                                                                                                                                 | Why                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| D1  | A new command, `lervo repository node remove`, ships in a release **before** the Hub stops                                               | 0.80.0 has no way to remove a registered Node (`pli_e22ab9b5`), and argo needs it to leave the Hub |
| D2  | A Node that is still registered keeps running. It ignores its old Hub settings and says so                                               | ADR-0694 keeps the Node as the local runtime. Stopping it would stop its knowledge work            |
| D3  | The old Node and Hub files are never deleted or rewritten                                                                                | The undo needs them                                                                                |
| D4  | An owner configuration that Lervo wrote becomes `standalone`. One a person wrote is left alone and reported                              | Lervo never overwrites a person's file                                                             |
| D5  | Old names stay readable: `hub` reader kind, `hub` owner mode, `hubSyncEnabled`, `hub_replication_import`, `sync.acknowledged` and others | Saved events and files use them                                                                    |
| D6  | The 7 command packages are removed in the same pull request                                                                              | Once the Hub is gone, nothing can send them a command                                              |
| D7  | The ssh copy between the Mac and WSL (`repository-replica-*`) stays                                                                      | It is not Hub code. Removing WSL support is separate work                                          |
| D8  | `lervo repository node apply` refuses a **new** Node                                                                                     | Today it needs a Hub destination. Offering a Node without one would be new design                  |
| D9  | The ADE line goes in its own small pull request                                                                                          | ADR-0694 decision 4 says so. Nothing produces that line today                                      |

**D1 in detail.** The command has `plan`, `apply --write` and `restore --write`. It stops the Node's service, copies the service file, the Node configuration and the registry entry into a backup, and then removes the service file and the entry. It never deletes the configuration or the token. If the service does not stop, it changes nothing and says why. After it, the Mac's knowledge service takes over the checkout. It is tested on a copy before anyone runs it on argo.

**D2 in detail.** A Node with old Hub settings prints one warning at each start, as [ADR-0673](../../execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) did for Discord settings.

## The order

| Step | Pull request                                                          | Waits for                                         |
| ---- | --------------------------------------------------------------------- | ------------------------------------------------- |
| 1    | This list                                                             | Orin                                              |
| 2    | `node remove` (D1) and the ADE line (D9)                              | Orin for D1, the ADE reviewer for D9              |
| 3    | Release with step 2. Sena detaches lervo and argo, then stops the Hub | ADR-0694 steps 2 to 6. lervo does not need step 2 |
| 4    | Code removal (ADR-0694 step 7)                                        | Sena's report on #921                             |

## Can one pull request be reviewed?

Yes, if reviewers do not have to read the deletions line by line. The 16 whole packages alone are 39,063 lines, not 29,000. Almost all of that is whole files. The changed code is expected to be a few thousand lines.

ADR-0694 asks for one pull request. It is split into commits, and each commit builds:

| Commit | Content                                                | How to review                                                            |
| ------ | ------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1      | Read old settings and report them. Old-data tests      | Line by line                                                             |
| 2      | The Node runs without a Hub                            | Line by line                                                             |
| 3      | The CLI and the knowledge runtime stop calling the Hub | Line by line                                                             |
| 4      | Delete what nothing uses any more                      | `git show --diff-filter=d` must show only manifest, lock and alias lines |
| 5      | Build, CI, the new check, baselines                    | Line by line                                                             |
| 6      | Documents, skill, release intent                       | Read                                                                     |

If commits 1 to 3 pass 3,000 changed lines, they move to their own pull request first. It may merge only after Sena's report as well.

## CI check

The check goes into `scripts/quality/check-package-boundaries.mjs`, which `pnpm architecture:check` runs. It keeps one list of the removed packages and fails when:

- a `package.json` names one,
- a source, test or script file imports one,
- `tsconfig.json` or `vitest.config.ts` has an alias for one,
- a removed directory exists again.

Documents and `.changes` are not checked, because history names these packages. A test adds one forbidden import of each kind and expects a failure.

## Undo after the removal

1. Revert the pull request's merge, or install the last tag that shipped the Hub. After other work lands on top, use the tag. A revert may conflict by then.
2. Sena starts the Hub from its backup.
3. A removed Node comes back with `lervo repository node remove restore --write`.
4. Put back any `config.json` and token that Sena moved. Both must return.
5. Run `lervo upgrade`. It finds the old settings (D3) and chooses Hub mode by itself.

Three things stay as they are after an undo:

- A raised event format stays raised. The Hub from the last tag must read that format. v0.80.0 shares the event contract that reads 21, but its Hub was not tried.
- Events written meanwhile are sent then. The Hub's position in the event chain is the starting point (`destination-reconciliation.ts`).
- The Hub's data is as old as its backup.

Steps 1 to 5 have not been tried. They are tried on a copy before the removal merges.

## Open pull requests that overlap

Checked by file name on 2026-12-02. The removal starts from a fresh `main` after these merge.

| Pull request                                                     | Shared files                                                                                                                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #958                                                             | `operating-attention-ownership.ts` and its test, `application-contract/src/operating-attention.ts`, `report-contract.md`, `code-convention-reviews.json`, `messages.en.json` |
| #907                                                             | The same, without `messages.en.json`                                                                                                                                         |
| #957                                                             | `pnpm-lock.yaml` only                                                                                                                                                        |
| #951, #952, #953, #954, #955, #956, #959, #960, #962, #963, #964 | None found                                                                                                                                                                   |

## Plan items

None was closed.

| Item                                                                   | What to do                                | Why                                            |
| ---------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| `pli_4f6e7c93` remove Hub, Worker and WSL support                      | Keep open after the removal               | WSL copy support stays (D7)                    |
| `pli_e22ab9b5` no command removes a Node                               | Done when D1 ships                        | D1 is the command                              |
| `pli_5aa35704` withdraw a candidate across Hub hosts                   | Cancel when the removal merges            | No exchange is left                            |
| `pli_22a76940` Hub writer, replicas, heartbeat                         | Cancel now. Noel owns it                  | ADR-0694 removed that rollout step             |
| `pli_901c2ce7` prefer WSL for the lease                                | Cancel now                                | Its owner rule was replaced by `rule_b55c6d92` |
| `pli_161a69e2` Hub import leaves a branch binding behind               | Cancel when the removal merges            | The import goes                                |
| `pli_c08c0f24`, `pli_0d3103f1`, `pli_ffe3d2d0` deploy or check the Hub | Cancel when the Hub stops. Sena owns them | No Hub is left to deploy                       |
| `pli_0746960b` footer mockup with "Hub disconnect"                     | Drop that part only                       | Nothing is left to report                      |
| `pli_f94548f0` replica service on the Mac                              | Not here. Sena's                          | Not Hub code (D7)                              |

## ADR-0694's status

It says `proposed`. It should say `accepted` when Orin accepts this list, in this pull request, because the owner decided it and its first steps are under way. After the removal merges, its "Verification" section gets the evidence. The status stays `accepted`.

## What is not known

- Whether a saved event in any repository holds a managed-run approval that came from the Hub. Until a scan of copies says no, its schema stays.
- Whether anything outside this repository reads the Hub schemas from the published schema catalog.
- Whether `pli_6e00d129`, argo's failed knowledge cycle, has anything to do with the Hub.
