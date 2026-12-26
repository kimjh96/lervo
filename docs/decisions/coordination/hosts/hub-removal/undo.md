# Hub removal: undo

Status: `accepted`
As of: 2026-12-04, after Sena's copy test with v0.83.0
Part of: [Hub removal](../hub-removal.md).

**WSL must not work on a project while the Mac runs it as `standalone`.** A `standalone` Mac does not ask the Hub, so both would change the same project.

This page covers an undo **after the Hub has stopped**. Before that, parts L and A on #921 have their own undo.

## Which projects go back

Sena's [list on #921](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339833113) says which host ran each project.

| Project                      | Who ran it before                                                 | In an undo                                                                       |
| ---------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| lervo, at format 22          | The Mac, through the Hub                                          | **Does not go back yet.** See the rule below                                     |
| argo, at format 20           | The Mac, through the Hub                                          | Goes back. WSL starts only after the Mac holds its Hub lease                     |
| argo, at format 21 or 22     | The Mac, through the Hub                                          | **Does not go back yet.** See the rule below                                     |
| flemo, shiflo, plen, digimon | WSL, until 2026-12-01. The Mac does not run them                  | Nothing on the Mac waits for them. They start on WSL last, and are checked there |
| axli                         | WSL, until 2026-12-01. The Mac now runs it alone, as `standalone` | Does not go back. WSL's axli unit stays **disabled**                             |

**The rule for format 21 and later:** a project at 21 or later does not go back until a copy test shows that the Hub from the last tag reads its format. Yuna then decides again.

- On 2026-12-04 the copy test showed that the Hub from v0.83.0, the last tag with Hub code, reads formats 1 to 22 ([Sena on #921](https://github.com/kimjh96/lervo/pull/921#issuecomment-7402108086)).
- lervo, argo and axli are all at 22. Yuna has not decided again yet.
- Until then such a project stays `standalone` on the Mac, the steps do not wait for it, and its WSL unit stays disabled.
- The old Node of argo never starts again, whatever is decided.

"Hub projects" below means lervo and argo, without those that this rule keeps on the Mac. There may be none. Then skip steps 5 and 6.

Old folders under `~/orca` and `~/.lervo/canary` still say `hub`. They are not registered, so the Mac does not run them. Keep them unregistered, and do not put their settings back.

## The steps

| Step | Do                                                                                                                                                                                                                                                                                       | Go on only when                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Ask the owner. `rule_b55c6d92` retires the Hub, the Worker and WSL, so starting them goes against it                                                                                                                                                                                     | **The owner says to go back**, and a new owner rule replaces that one                                                                               |
| 1    | Pin the Mac's follower to the tag being installed: `lervo host upgrade --follow --pin <tag>`. Hold every project                                                                                                                                                                         | The pin shows, every project is held, and no knowledge cycle is running                                                                             |
| 2    | Stop every Node                                                                                                                                                                                                                                                                          | No Node runs                                                                                                                                        |
| 3    | Install the distribution built from the last tag that shipped the Hub (v0.83.0), or revert the pull request's merge. After other work lands on top, use the tag, because a revert may conflict. Never install a source build of the Hub: it lacks the interface files and does not start | The CLI and the knowledge service both run that version                                                                                             |
| 4    | Check that all six WSL units and WSL's follower are **disabled**, not only stopped. An enabled unit starts again with WSL. Then start the Hub from its backup                                                                                                                            | All of them are disabled, and the Hub answers                                                                                                       |
| 5    | Put back each Hub project's whole `nodes/` folder. For its removed Node, follow [the rule below](#when-a-removed-node-may-come-back)                                                                                                                                                     | The knowledge service has let go of every Hub project that has a Node                                                                               |
| 6    | In each Hub project, still held, run `lervo knowledge convergence delegation seed --json`                                                                                                                                                                                                | Each Hub project reports Hub mode                                                                                                                   |
| 7    | Release the holds and run `lervo upgrade` in each project. This also replaces and starts the Nodes that are still registered                                                                                                                                                             | Each Hub project **holds a lease**: its verdict is `role: owner` in mode `hub`. Each Node is `ready`. Every other Mac project is still `standalone` |
| 8    | Make the WSL checks below for flemo, shiflo, plen and digimon                                                                                                                                                                                                                            | Every check passes                                                                                                                                  |
| 9    | On WSL, start the units of those four, **one project at a time**                                                                                                                                                                                                                         | Its verdict is `role: owner` in mode `hub`. Only then start the next one                                                                            |
| 10   | Check the units that stay off                                                                                                                                                                                                                                                            | axli's, lervo's and argo's WSL units, if they exist, are still **disabled**                                                                         |

- **Why step 2:** a Node from the removal release always chooses `standalone`. Left running, it would undo step 6. An upgrade cannot replace it while its project is held.
- **Why step 6 uses `seed`:** `lervo upgrade` skips a held project. Nobody edits the owner file by hand.
- **Why step 7 asks for a lease:** if the Hub cannot be reached, `seed` can still write Hub mode. Only a lease proves that the Hub coordinates the project.
- **If steps 1 to 7 fail:** hold every project again and keep the WSL units off.
- **If steps 8 to 10 fail:** stop and disable the unit that failed, and start no more. The Mac does not run those four, so nothing on the Mac changes.

## WSL checks before step 9

Checking after a unit runs is too late.

| Check                                                                                        | Why                                                                                                               |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| WSL runs 0.80.0 or newer, from a release that still has the Hub code                         | [Already required](https://github.com/kimjh96/lervo/pull/921#issuecomment-7335975835)                             |
| WSL's follower stays disabled, or is pinned to that version                                  | Step 1 pins only the Mac's. A release without the Hub code turns a WSL Node `standalone`                          |
| The unit reads its project's event format                                                    | The same rule as for argo's old Node                                                                              |
| The Mac has not registered the project, and no Mac worker serves it                          | On 2026-12-02 the Mac has only argo, axli and lervo. That can change                                              |
| `dev.lervo.repository-replica` on the Mac is stopped, and stays stopped until step 10 passes | It [runs Lervo commands on WSL](https://github.com/kimjh96/lervo/pull/921#issuecomment-7338514708) for these four |
| The WSL checkout is fetched, and its uncommitted work is known                               | It has not run since 2026-12-01                                                                                   |

**lervo and argo on WSL:** both units stay disabled, because the Mac runs these projects. lervo is in the backup of the WSL checkouts, so it may have a unit. argo is not in that backup, so it probably has none. **Sena confirms both.**

## When a removed Node may come back

**Never put back the registry entry or the login file of a Node that cannot read the project's format.** The login file can start the old Node at the next login, before step 7 replaces it.

| Case                                                  | What to do                                                                                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its runtime reads the project's format, checked first | Put back the entry and the login file in step 5                                                                                                                                                                                       |
| argo at format 20                                     | Its old Node reads 20. Put it back as in part A's undo                                                                                                                                                                                |
| argo at format 21 or later                            | **Never start the old Node**, whatever a later test of the Hub shows. It reads formats only up to 20. Its entry and its login file stay in the backup. Its `nodes/` folder stays there too, unless Yuna decides that argo may go back |

argo at 21 or later runs without a Node, in the Mac's knowledge service. `lervo upgrade` in step 7 finds no registered Node, reports the Node stage as `current`, and starts nothing. This is read from `upgrade-node.ts` and not tried.

If argo must have a Node again, it needs a new one from a release that reads its format. Check that release's reader before any login file returns.

## What an undo does not take back

- A raised event format stays raised. The Hub from v0.83.0 reads formats 1 to 22, as the copy test showed.
- Events written meanwhile are sent then. The Hub's position in the event chain is the starting point (`destination-reconciliation.ts`).
- The Hub's data is as old as its backup.

**The copy test (2026-12-04, v0.83.0, [Sena on #921](https://github.com/kimjh96/lervo/pull/921#issuecomment-7402108086)):**

- **Passed:**
  - The Hub started from a copy of the WSL Hub backup and reported `ready`. It reads formats 1 to 22.
  - It took argo's copy to its latest event, 114 of them at format 22.
  - lervo's 2,570 events at 21 and 6,387 at 22 passed its event check.
  - Step 1 held. Steps 5 and 6 brought both projects back to `hub` mode. Step 7's lease granted `role: owner` to both.
- **Not tried:**
  - Step 7's `lervo upgrade`, because the copy blocked `launchctl` so no real service was touched.
  - Steps 2 to 4 and 8 to 10, which need the real Mac and WSL.

Starting the four on WSL again cannot be tried on a copy of the Mac. Sena checks it on WSL in step 9.
