# What the owner sees

Status: `proposed`
As of: 2026-11-30

This page belongs to [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). Mira's hosts mockup v7 is the reference for every screen named here. Case 15's frames are `15-detail`, `15-keep`, `15-pending`, `15-kept`, `15-failed`, and `15-offline`.

## By mockup case

| Case                              | Conversation                                                                                                                                                                            | Sidebar               | Hosts sheet                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------- |
| 1 Mac only                        | Nothing new                                                                                                                                                                             | Nothing new           | The Mac as Hub and worker                   |
| 2, 4, 6 Agents on several workers | A mark beside a remote agent's name; popover says why                                                                                                                                   | Nothing               | Each worker's agents and load               |
| 3 Mac Hub slept and woke          | One line, written when the Mac goes to sleep and read when it is opened again, that says what happened ("노트북 Mac slept from 23:10 to 07:42 …"), with the way to move the Hub         | Nothing               | The same line and the suggestion            |
| 5 Mac closed                      | One line per moved agent; for a turn that did not end in time, one quiet line that it resumed elsewhere from its checkpoint (`05-cutoff`)                                               | Nothing               | No agent on the Mac                         |
| 7 Worker dropped                  | Attention line for the cut-off turn; quiet resume line; when the dropped worker returns with a superseded turn that made an external effect, one quiet line naming it (`07-superseded`) | Nothing               | The worker in attention color               |
| 8 Hub unreachable                 | Last-seen state; a message sent meanwhile shows "Not sent yet" until the Hub is back; one line after reconnect                                                                          | One note, until back  | Hub in attention color; last-seen states    |
| 9 No worker can take an agent     | One line naming what is missing                                                                                                                                                         | Needs-you dot         | The missing requirement on the worker's row |
| 10 Pinned to an offline worker    | Lock mark, one line, popover reason                                                                                                                                                     | Nothing               | The agent waits there, kept by the owner    |
| 11 First remote worker            | Nothing new                                                                                                                                                                             | Nothing               | Attach form, then the Hub move suggestion   |
| 12 Hub move                       | One quiet line after                                                                                                                                                                    | Nothing               | Preview, progress, verification             |
| 14 Move and failed move           | One quiet line each                                                                                                                                                                     | Nothing               | A failed move's fix on the worker's row     |
| 15 Agent detail                   | One quiet line for a kept move or a failed one                                                                                                                                          | Lock on the agent row | Not changed                                 |

Case 13, Members, is a placeholder and is not built.

### Several agents

Where several agents appear together, in the conversation header, a sidebar conversation row, and a Hosts sheet worker row, their marks form one overlapping group of at most three places: up to three marks, or two marks and `+N` past three. The names read the same way: up to three names, and past three the first two and "and N more" ("Kian, Haru 외 2명" on a Korean screen). In the sidebar, one working ring surrounds the group. Mira's mockup holds this as its common rule "Several agents".
