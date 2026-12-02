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
- **lervo still uses the Hub.** argo has switched to `standalone`, but its first cycle is **not confirmed** yet. The Hub may stop only after both are detached.
- **Stopping the Hub waits for no release.** Sena detaches both projects by hand, with steps approved on #921.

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
| [Related work](hub-removal/related-work.md)                      | Open pull requests and plan items                          |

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

|     | Decision                                                                                                                                     | Why                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| D1  | No new command. argo's Node is removed by hand, with the [approved steps](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339253144) | argo has the only Node on this Mac, so a command would be used once. Yuna decided this on #966 |
| D2  | A Node that is still registered keeps running. It ignores its old Hub settings and says so                                                   | ADR-0694 keeps the Node as the local runtime. Stopping it would stop its knowledge work        |
| D3  | **The CLI** never deletes or rewrites the old Node and Hub files                                                                             | The undo needs them. Sena moves some by hand, after a backup                                   |
| D4  | An owner configuration that Lervo wrote becomes `standalone`. One a person wrote is left alone and reported                                  | Lervo never overwrites a person's file                                                         |
| D5  | Old names stay readable: `hub` reader kind, `hub` owner mode, `hubSyncEnabled`, `hub_replication_import`, `sync.acknowledged` and others     | Saved events and files use them                                                                |
| D6  | The 7 command packages are removed in the same pull request. A run that needs their approval is refused                                      | Once the Hub is gone, nothing can send them a command                                          |
| D7  | The ssh copy between the Mac and WSL (`repository-replica-*`) stays                                                                          | It is not Hub code. Removing WSL support is separate work                                      |
| D8  | `lervo repository node apply` refuses a **new** Node                                                                                         | Today it needs a Hub destination. Offering a Node without one would be new design              |
| D9  | The ADE line goes in its own small pull request                                                                                              | ADR-0694 decision 4 says so. Nothing produces that line today                                  |

**D1 in detail.** If the by-hand steps fail on argo, or another Mac needs to remove a Node, a command is the fallback. Yuna decides that on #921. It would have to survive a crash between any two steps. Its restore would start the Node only after the knowledge service has let go of the checkout.

**D2 in detail.** A Node with old Hub settings prints one warning at each start, as [ADR-0673](../../execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) did for Discord settings.

## The order

| Step | Pull request                                                      | Waits for                         |
| ---- | ----------------------------------------------------------------- | --------------------------------- |
| 1    | This list                                                         | Orin                              |
| 2    | The ADE line (D9). It can merge at any time                       | The ADE reviewer                  |
| 3    | None. Sena finishes argo, then detaches lervo, then stops the Hub | ADR-0694 steps 2 to 6. No release |
| 4    | Code removal (ADR-0694 step 7)                                    | Sena's report on #921             |

## Can one pull request be reviewed?

Yes, if reviewers do not have to read the deletions line by line. The 16 whole packages alone are 39,063 lines, not 29,000. Almost all of that is whole files. The changed code is expected to be a few thousand lines.

ADR-0694 asks for one pull request. It is split into commits:

| Commit | Content                                                                                                                                     | How to review                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 1      | Read old settings and report them. Old-data tests                                                                                           | Line by line                     |
| 2      | The Node runs without a Hub                                                                                                                 | Line by line                     |
| 3      | The CLI and the knowledge runtime stop calling the Hub. Every other edit of a kept file, such as `sync/src/index.ts` and the schema catalog | Line by line                     |
| 4      | Whole files deleted, plus manifest, lock and alias lines. No other edit                                                                     | Compare with the list, see below |
| 5      | Build scripts, CI, the new check, baselines                                                                                                 | Line by line                     |
| 6      | Documents, skill, release intent                                                                                                            | Read                             |

**Checking commit 4:**

- `git show --no-renames --diff-filter=D --name-only` gives the deleted files. Each needs a Remove row, and each Remove row must be gone.
- The same command with `--diff-filter=d` may show only manifest, lock and alias files.
- For each deleted test of behavior that stays, the pull request names the test that replaces it.

Typecheck and tests run on **every** commit, because CI checks only the last one. If commits 1 to 3 pass 3,000 changed lines, they get their own pull request first, after Sena's report. Then ADR-0694 step 7 and U1 change too, because an undo reverts two pull requests.

## CI check

The check goes into `scripts/quality/check-package-boundaries.mjs`, which `pnpm architecture:check` runs. It keeps one list of the removed packages and fails when:

- a `package.json` names one,
- a source, test or script file imports one,
- `tsconfig.json` or `vitest.config.ts` has an alias for one,
- a removed directory exists again.

Documents and `.changes` are not checked, because history names these packages. A test adds one forbidden import of each kind and expects a failure.

## Undo after the removal

**WSL must not work while the Mac is still `standalone`.** A `standalone` Mac does not ask the Hub, so both would change the same project.

| Step | Do                                                                                                                                                                                   | Go on only when                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 1    | Pin the Mac's follower to the tag being installed: `lervo host upgrade --follow --pin <tag>`. Hold every project                                                                     | The pin shows, every project is held, and no knowledge cycle is running |
| 2    | Stop every Node                                                                                                                                                                      | No Node runs                                                            |
| 3    | Install the last tag that shipped the Hub, or revert the pull request's merge. After other work lands on top, use the tag, because a revert may conflict                             | The CLI and the knowledge service both run that version                 |
| 4    | Start the Hub from its backup, **without** the WSL residents                                                                                                                         | The Hub answers                                                         |
| 5    | Put back each project's whole `nodes/` folder. Do not put back argo's Node once argo is at format 21. For any other removed Node, put back its registry entry and its login file too | The knowledge service has let go of every project that has a Node       |
| 6    | In each project, still held, run `lervo knowledge convergence delegation seed --json`                                                                                                | **Every** project reports Hub mode                                      |
| 7    | Release the holds and run `lervo upgrade` in each project. This also replaces and starts the Nodes                                                                                   | Every project is still in Hub mode, and each Node is `ready`            |
| 8    | Start the WSL residents                                                                                                                                                              | Both hosts show the same lease holder for each project                  |

- **Why step 2:** a Node from the removal release always chooses `standalone`. Left running, it would undo step 6. An upgrade cannot replace it while its project is held.
- **Why step 6 uses `seed`:** `lervo upgrade` skips a held project. Nobody edits the owner file by hand.
- **Why not argo's Node:** the old Node reads formats only up to 20, so after the raise to 21 it must **never start again**. Its login file would start it at login. Without a Node, the knowledge service runs argo in Hub mode from its `nodes/` folder.
- **If a step fails:** hold every project again and keep the WSL residents off.

Three things stay as they are after an undo:

- A raised event format stays raised. The Hub that runs today cannot read 21. The Hub from the last tag must. v0.80.0 shares the event contract that reads 21, but its Hub was not tried.
- Events written meanwhile are sent then. The Hub's position in the event chain is the starting point (`destination-reconciliation.ts`).
- The Hub's data is as old as its backup.

These steps have not been tried. They are tried on a copy before the removal merges.

## ADR-0694's status

It says `accepted`, from the commit that answers Orin's second review of this list. Its undo text changed in the same commit, for the reason above. After the removal merges, its "Verification" section gets the evidence, and the status stays `accepted`.

## What is not known

- Whether a saved record in any repository holds a managed-run approval that came from the Hub. No event schema that Orin found refers to it. Until a scan of copies says no, its schema stays.
- Whether anything outside this repository reads the Hub schemas from the published schema catalog.
