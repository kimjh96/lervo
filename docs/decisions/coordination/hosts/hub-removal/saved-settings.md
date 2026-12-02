# Hub removal: saved settings

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

The rule for every saved file: the new CLI **reports it or converts it**. It never crashes on it, and it never drops it silently.

## What the new CLI does with each saved file

| Saved file or value                                                                 | Today                                                                                      | With the new CLI                                                                                                               | Undo                                          | Proof            |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------- |
| `convergence-owner-host.json` in Hub mode, written by Lervo                         | Takes the Hub lease                                                                        | Becomes `standalone` at the first check. Keeps `hostId` and the publication setting                                            | U2. The old Node settings bring Hub mode back | P4               |
| The same file, written or edited by a person                                        | Takes the Hub lease                                                                        | Left alone. Knowledge work stays read-only and reports `convergence_owner_hub_retired`                                         | U2                                            | P4               |
| The same file, unreadable                                                           | Read-only, with attention                                                                  | The same as today                                                                                                              | —                                             | P4               |
| `convergence-owner-host-derivation.json`                                            | Says who wrote the file                                                                    | Still read. New files say source `none`                                                                                        | U2                                            | P4               |
| `convergence-owner.json` with mode `hub`                                            | Last owner answer                                                                          | Still read. The next check replaces it                                                                                         | U2                                            | P4               |
| `nodes/<projectId>/config.json`                                                     | Names the project's Hub, and the token to use                                              | Never read for a connection. Reported once, by path. Not deleted                                                               | U2                                            | P3 P4            |
| `nodes/<projectId>/secrets/hub-sync.token` **without** `config.json`                | Still Hub state. Paired with the Hub address of any other checkout on this Mac in Hub mode | Never read for a connection. Reported once, by path. Not deleted                                                               | U2                                            | P3 P4            |
| A Node's own config with `hub`, `sync`, `remoteCommands` or `workspaceCoordination` | Required or used                                                                           | Ignored. One warning at each start                                                                                             | U2                                            | P4               |
| A Node's config with a **broken** `hub` block                                       | The Node refuses to start                                                                  | The Node starts. The block is ignored before any check                                                                         | U2                                            | P4               |
| `node-fleet.json` entry with a Hub destination                                      | Required                                                                                   | Still read. The destination is only a label                                                                                    | U2                                            | P4               |
| The Node health file                                                                | Needs the Hub parts                                                                        | Old and new files are both read. The shape does not change. See [the Node](node.md)                                            | U2                                            | P4               |
| `.lervo/project.json` with `hubSyncEnabled`                                         | Turns on Hub sync                                                                          | Still valid, and has no effect on sync or on format raises. `true` is reported once. The version 1 mandate check still uses it | U2                                            | P4               |
| `.lervo/data/event-contract.json` that names a `hub` reader                         | Records who could read                                                                     | Still valid. Never rewritten until the next format raise                                                                       | U2                                            | P4               |
| `policy.sqlite`, `remote-command-replay.sqlite`, unsent outbox rows for the Hub     | Hub state                                                                                  | Left on disk, unread                                                                                                           | U2                                            | P4               |
| Candidate exchange state                                                            | Says which rules were shared                                                               | Left on disk, unread. **A rule candidate not yet applied is applied here**                                                     | U2                                            | P4               |
| `operators/hub_wsl_primary`                                                         | No code in this repository reads or writes it                                              | Left alone. Sena's row below                                                                                                   | U3                                            | Search of `main` |

## New codes

| Code                            | Where                            | Required fields                         | Privacy                              | What it means                                                                                                   |
| ------------------------------- | -------------------------------- | --------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `convergence_owner_hub_retired` | Owner check and attention        | `mode`, `hostHash`, `observedAt`        | No address, token or path of a token | A person's owner file still asks for a Hub. Knowledge work in this checkout is read-only until the file changes |
| `node_config_hub_ignored`       | Node start log and `node status` | `code`, the names of the ignored fields | Names only, no values                | The Node runs without a Hub. The old fields do nothing                                                          |
| `hub_settings_unused`           | Attention, notice only           | Kind and path of each file              | No content                           | Old Hub files are on this Mac. Nothing uses them                                                                |

The first needs a person and names the fix: delete or rename that one file, and the next check writes a `standalone` one. The other two are notices, and no work waits for them.

## A Mac that still has a registered Node

No 0.80.0 command removes one (`pli_e22ab9b5`). `lervo repository unregister` removes only the repository entry, and leaves the Node.

No new command is added (D1). This says what the removal release does.

| Case                                      | What the released CLI does                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Upgraded, Node still registered           | Updates the Node. It runs without a Hub (D2)                                                             |
| Update fails                              | Undoes the Node update, as today, and reports why. The old Node keeps running                            |
| Repository held                           | Skips it, as today. The old Node keeps running, and reports the Hub as unavailable                       |
| Operator wants no Node                    | No command. The steps approved on #921 are the procedure. A real need on another Mac becomes a plan item |
| Config file is already gone               | `lervo upgrade` reports the Node as blocked, and names the missing file                                  |
| `lervo repository unregister` with a Node | Still removes only the repository entry, but says that a Node remains                                    |

**Trap:** the Node uses `nodes/<projectId>/config.json` as its own settings. If that file goes while the Node can still start, the Node fails at its next start. The approved steps avoid this: they stop the Node and take its login file away first.

## The Mac and WSL: Sena's rows

Listed only. Nobody else touches them.

| Where | What                                                                                             | Plan                                                                                                    | Replacement                 | Undo                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| Mac   | argo's Node `com.lervo.node.a08ac353ad18d5f08cf7f441`, which was registered to `hub:wsl-primary` | Already removed by part A. Never start it again after the raise to 21                                   | The Mac's knowledge service | U3, before the raise only. See [Undo](undo.md)                                             |
| Mac   | lervo: Hub mode, no Node. Held a lease at 08:07Z on 2026-12-02                                   | Detach. See [case 1](upgrade.md)                                                                        | `standalone`                | U3                                                                                         |
| Mac   | argo: `standalone` since 08:22Z on 2026-12-02, first cycle **not confirmed**                     | Finish. See [case 2](upgrade.md)                                                                        | `standalone`                | U3, before the raise only. After it, argo does not go back to the Hub. See [Undo](undo.md) |
| Mac   | axli: already `standalone`                                                                       | Keep                                                                                                    | —                           | —                                                                                          |
| Mac   | Six `nodes/prj_*` folders, with `config.json` and `secrets/hub-sync.token`                       | argo's has moved whole. lervo's moves whole in part L. The other four: back up, then move whole         | `standalone`                | U3                                                                                         |
| Mac   | `operators/hub_wsl_primary`                                                                      | Left alone by both parts. The code that looks for Hub settings does not read it. Back up before it goes | None                        | U3                                                                                         |
| Mac   | `dev.lervo.repository-replica`                                                                   | Stop, as its own step (`pli_f94548f0`)                                                                  | None                        | Start it again                                                                             |
| Mac   | `com.lervo.host.follow`                                                                          | Keep                                                                                                    | —                           | —                                                                                          |
| WSL   | `lervo-hub.service`, its forwarding service and its socket                                       | Back up the data, then stop. Keep all data                                                              | None                        | Start them again                                                                           |
| WSL   | Six Node units and the follower                                                                  | Already stopped                                                                                         | The Mac                     | Start them again                                                                           |

Proof for these rows: Sena's report on #921, with the service states and the time.
