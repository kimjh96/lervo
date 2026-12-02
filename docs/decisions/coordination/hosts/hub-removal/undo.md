# Hub removal: undo

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md).

**WSL must not work on a project while the Mac runs it as `standalone`.** A `standalone` Mac does not ask the Hub, so both would change the same project.

## Which projects go back

Sena's [list on #921](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339833113) says which host ran each project.

| Project                      | Who ran it before the Hub retired                                 | In an undo                                                                                              |
| ---------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| lervo                        | The Mac, through the Hub                                          | Goes back first. WSL starts only after the Mac holds its Hub lease                                      |
| argo at format 20            | The Mac, through the Hub                                          | The same as lervo                                                                                       |
| argo at format 21            | The Mac, through the Hub                                          | **Does not go back.** It stays `standalone` on the Mac, and WSL's argo unit, if there is one, stays off |
| flemo, shiflo, plen, digimon | WSL, until 2026-12-01. The Mac does not run them                  | Nothing on the Mac waits for them. They start on WSL last, and are checked there                        |
| axli                         | WSL, until 2026-12-01. The Mac now runs it alone, as `standalone` | Does not go back. **WSL's axli unit stays off**, because both hosts would change the same project       |

"Hub projects" below means **lervo**, and **argo only while it is at format 20**.

**When the argo rule may change:** if a copy test shows that the Hub from the last tag reads format 21, Yuna decides again. Until then argo at 21 does not go back.

Old folders under `~/orca` and `~/.lervo/canary` still say `hub`. They are not registered, so the Mac does not run them. Keep them unregistered, and do not put their settings back.

## The steps

| Step | Do                                                                                                                                                       | Go on only when                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1    | Pin the Mac's follower to the tag being installed: `lervo host upgrade --follow --pin <tag>`. Hold every project                                         | The pin shows, every project is held, and no knowledge cycle is running                                                 |
| 2    | Stop every Node                                                                                                                                          | No Node runs                                                                                                            |
| 3    | Install the last tag that shipped the Hub, or revert the pull request's merge. After other work lands on top, use the tag, because a revert may conflict | The CLI and the knowledge service both run that version                                                                 |
| 4    | Start the Hub from its backup, **without** the WSL residents                                                                                             | The Hub answers                                                                                                         |
| 5    | Put back each Hub project's whole `nodes/` folder. For its removed Node, follow the rule below                                                           | The knowledge service has let go of every Hub project that has a Node                                                   |
| 6    | In each Hub project, still held, run `lervo knowledge convergence delegation seed --json`                                                                | Each Hub project reports Hub mode                                                                                       |
| 7    | Release the holds and run `lervo upgrade` in each project. This also replaces and starts the Nodes that are still registered                             | Each Hub project **holds a lease**: its verdict is `role: owner` in mode `hub`. Each Node is `ready`                    |
| 8    | On WSL, start the units of the Hub projects, if WSL has any. Leave argo's off if argo is at 21                                                           | Both hosts show the same lease holder for each Hub project                                                              |
| 9    | On WSL, start the units of flemo, shiflo, plen and digimon. Leave axli's off, and argo's if argo is at 21                                                | **On WSL**, each of the four is active and its verdict is `role: owner` in mode `hub`. The units left off are still off |

- **Why step 2:** a Node from the removal release always chooses `standalone`. Left running, it would undo step 6. An upgrade cannot replace it while its project is held.
- **Why step 6 uses `seed`:** `lervo upgrade` skips a held project. Nobody edits the owner file by hand.
- **Why step 7 asks for a lease:** if the Hub cannot be reached, `seed` can still write Hub mode. Only a lease proves that the Hub coordinates the project.
- **If a step fails:** hold every project again and keep the WSL units off. If step 9 fails, stop only the unit that failed. The Mac does not run those four, so nothing on the Mac changes.

## When a removed Node may come back

**Never put back the registry entry or the login file of a Node that cannot read the project's format.** The login file can start the old Node at the next login, before step 7 replaces it.

| Case                                                  | What to do                                                                                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its runtime reads the project's format, checked first | Put back the entry and the login file in step 5                                                                                                                                                                                       |
| argo at format 20                                     | Its old Node reads 20. Put it back as in part A's undo                                                                                                                                                                                |
| argo at format 21                                     | **Never start the old Node**, whatever a later test of the Hub shows. It reads formats only up to 20. Its entry and its login file stay in the backup. Its `nodes/` folder stays there too, unless Yuna decides that argo may go back |

argo at 21 runs without a Node, in the Mac's knowledge service. `lervo upgrade` in step 7 finds no registered Node, reports the Node stage as `current`, and starts nothing. This is read from `upgrade-node.ts` and not tried.

If argo must have a Node again, it needs a new one from a release that reads 21. Check that release's reader before any login file returns.

## What an undo does not take back

- A raised event format stays raised. The Hub that runs today cannot read 21. The Hub from the last tag must. v0.80.0 shares the event contract that reads 21, but its Hub was not tried.
- Events written meanwhile are sent then. The Hub's position in the event chain is the starting point (`destination-reconciliation.ts`).
- The Hub's data is as old as its backup.

These steps have not been tried. **Before the removal pull request merges, a trial on a copy must show two things:**

1. The steps work.
2. **The Hub from the last tag reads format 21.** Step 4 only shows that the Hub answers, which is not enough.

Starting the four on WSL again cannot be tried on a copy of the Mac. Sena checks it on WSL in step 9.
