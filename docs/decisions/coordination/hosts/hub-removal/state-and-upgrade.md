# Hub removal: saved settings and upgrade

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

The rule for every saved file: the new CLI **reports it or converts it**. It never crashes on it, and it never drops it silently.

## What the new CLI does with each saved file

| Saved file or value                                                                 | Today                                         | With the new CLI                                                                                 | Undo                                          | Proof            |
| ----------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------- |
| `convergence-owner-host.json` in Hub mode, written by Lervo                         | Takes the Hub lease                           | Becomes `standalone` at the first check. Keeps `hostId` and the publication setting              | U2. The old Node settings bring Hub mode back | P4               |
| The same file, written or edited by a person                                        | Takes the Hub lease                           | Left alone. Knowledge work stays read-only and reports `convergence_owner_hub_retired`           | U2                                            | P4               |
| The same file, unreadable                                                           | Read-only, with attention                     | The same as today                                                                                | —                                             | P4               |
| `convergence-owner-host-derivation.json`                                            | Says who wrote the file                       | Still read. New files say source `none`                                                          | U2                                            | P4               |
| `convergence-owner.json` with mode `hub`                                            | Last owner answer                             | Still read. The next check replaces it                                                           | U2                                            | P4               |
| `nodes/<projectId>/config.json` and `secrets/hub-sync.token`                        | Hub settings and token                        | Never read for a connection. Reported once, by path. Not deleted                                 | U2                                            | P3 P4            |
| A Node's own config with `hub`, `sync`, `remoteCommands` or `workspaceCoordination` | Required or used                              | Ignored. One warning at each start                                                               | U2                                            | P4               |
| A Node's config with a **broken** `hub` block                                       | The Node refuses to start                     | The Node starts. The block is ignored before any check                                           | U2                                            | P4               |
| `node-fleet.json` entry with a Hub destination                                      | Required                                      | Still read. The destination is only a label                                                      | U2                                            | P4               |
| The Node health file                                                                | Needs the Hub parts                           | Old and new files are both read                                                                  | U2                                            | P4               |
| `.lervo/project.json` with `hubSyncEnabled: true`                                   | Turns on Hub sync                             | Still valid, and has no effect on sync. Reported once. The version 1 mandate check still uses it | U2                                            | P4               |
| `.lervo/data/event-contract.json` that names a `hub` reader                         | Records who could read                        | Still valid. Never rewritten until the next format raise                                         | U2                                            | P4               |
| `policy.sqlite`, `remote-command-replay.sqlite`, unsent outbox rows for the Hub     | Hub state                                     | Left on disk, unread                                                                             | U2                                            | P4               |
| Candidate exchange state                                                            | Says which rules were shared                  | Left on disk, unread. **A rule candidate not yet applied is applied here**                       | U2                                            | P4               |
| `operators/hub_wsl_primary`                                                         | No code in this repository reads or writes it | Left alone. Sena's row below                                                                     | U3                                            | Search of `main` |

## New codes

| Code                            | Where                            | Required fields                         | Privacy                              | What it means                                                                                                   |
| ------------------------------- | -------------------------------- | --------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `convergence_owner_hub_retired` | Owner check and attention        | `mode`, `hostHash`, `observedAt`        | No address, token or path of a token | A person's owner file still asks for a Hub. Knowledge work in this checkout is read-only until the file changes |
| `node_config_hub_ignored`       | Node start log and `node status` | `code`, the names of the ignored fields | Names only, no values                | The Node runs without a Hub. The old fields do nothing                                                          |
| `hub_settings_unused`           | Attention, notice only           | Kind and path of each file              | No content                           | Old Hub files are on this Mac. Nothing uses them                                                                |

The first needs a person and names the fix: delete or rename that one file, and the next check writes a `standalone` one. The other two are notices, and no work waits for them.

## A Mac that still has a registered Node

No 0.80.0 command removes one (`pli_e22ab9b5`). `lervo repository unregister` removes only the repository entry, and leaves the Node.

Two releases share this work. The earlier one adds `node remove`. The removal release adds the rest.

| Case                                      | What the released CLI does                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Upgraded, Node still registered           | Updates the Node. It runs without a Hub (D2)                                                                                 |
| Update fails                              | Undoes the Node update, as today, and reports why. The old Node keeps running                                                |
| Repository held                           | Skips it, as today. The old Node keeps running, and reports the Hub as unavailable                                           |
| Operator wants no Node                    | `lervo repository node remove plan`, then `apply --write` (D1)                                                               |
| Config file is already gone               | `node remove` still works, and says the file was missing. `lervo upgrade` reports the Node as blocked and names that command |
| `lervo repository unregister` with a Node | Still removes only the repository entry, but says that a Node remains and names the command                                  |

**Trap:** the Node uses `nodes/<projectId>/config.json` as its own settings. Removing that file while the Node runs looks fine until it restarts. It then cannot start. So the Node is removed first, and the file second.

## Upgrade from 0.80.0 with a project in Hub mode: argo

Facts from Sena on #921: argo is held at format 20, and both followers are pinned to v0.79.0. Its Node runs an older runtime and is registered to `hub:wsl-primary`. Its knowledge runs inside that Node.

**Path A: detach first. Recommended, and needed before the Hub stops.**

| Step | Expected                                                                                                                                    | Who   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1    | Install the release with `node remove`. Nothing changes in argo while it is held                                                            | Sena  |
| 2    | `node remove` for argo. The Mac's knowledge service sees argo as its own                                                                    | Sena  |
| 3    | Back up and remove argo's Hub settings                                                                                                      | Sena  |
| 4    | Release the hold and run `lervo upgrade`                                                                                                    | Sena  |
| 5    | Owner becomes `standalone`, with publication `configured`, or `unavailable` with a cause. Up to one lease time of 30 minutes can pass first | Check |
| 6    | Format rises to 21. With no Node, the only reader is the CLI                                                                                | Check |
| 7    | One full knowledge cycle passes. `pli_6e00d129` may block this                                                                              | Check |

**Path B: the Hub is already gone, and the Node is still registered.** This is the case the removal release must survive. Steps 1 and 2 are read from the code, not yet tried.

| Step | Expected                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------ |
| 1    | The old Node keeps running. It reports `hub_unavailable` and retries. It does not stop by itself |
| 2    | With 0.80.0, a format raise stays blocked by `reader_inventory_hub_unavailable`                  |
| 3    | The removal release updates the Node. The Node warns, starts and becomes `ready`                 |
| 4    | The owner becomes `standalone`                                                                   |
| 5    | Format rises to 21. Readers are the CLI and the Node                                             |

### How we prove it

Never on the real argo. Sena makes the copy, the way Sena did for axli on #921: its own home, a clone without a remote, and no network. The copy has no token. A test server on the same machine stands in for the Hub, and must get zero requests.

| Test                              | Must show                                              |
| --------------------------------- | ------------------------------------------------------ |
| Path A on the copy                | Every step, and `restore` brings the Node back         |
| Path B on the copy                | Every step, with the Hub address answering nothing     |
| Path B with a person's owner file | Read-only, reported, file unchanged byte for byte      |
| Path B with a broken `hub` block  | The Node starts                                        |
| Down to 0.80.0 again              | 0.80.0 reads the same files and finds its Hub settings |
| Saved argo events                 | All read, and the count is the same before and after   |

The same cases run as automatic tests with small made-up files, so they do not depend on the copy.

## The Mac and WSL: Sena's rows

Listed only. Nobody else touches them.

| Where | What                                                                                   | Plan                                        | Replacement                 | Undo             |
| ----- | -------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------- | ---------------- |
| Mac   | argo's Node `com.lervo.node.a08ac353ad18d5f08cf7f441`, registered to `hub:wsl-primary` | Remove with D1                              | The Mac's knowledge service | U3, `restore`    |
| Mac   | Six `nodes/prj_*/config.json`                                                          | Back up, then remove, argo's after its Node | `standalone`                | U3               |
| Mac   | `operators/hub_wsl_primary`                                                            | Back up, then remove                        | None                        | U3               |
| Mac   | `dev.lervo.repository-replica`                                                         | Stop, as its own step (`pli_f94548f0`)      | None                        | Start it again   |
| Mac   | `com.lervo.host.follow`                                                                | Keep                                        | —                           | —                |
| WSL   | `lervo-hub.service`, its forwarding service and its socket                             | Back up the data, then stop. Keep all data  | None                        | Start them again |
| WSL   | Six Node units and the follower                                                        | Already stopped                             | The Mac                     | Start them again |

Proof for these rows: Sena's report on #921, with the service states and the time.
