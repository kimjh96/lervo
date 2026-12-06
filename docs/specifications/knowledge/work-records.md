# Work records: events, removals, the move of old records, and tests

Status: `planned`
As of: 2026-12-04

The contract of [ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md). The commands are in [work commands](work-records/commands.md), how conversations close in [closing](work-records/closing.md), which names a turn backs in [names](work-records/names.md), how a turn that ends while what it started still runs waits for that work in [waits](work-records/waits.md), and how a change reaches its agent where it works and a question for the owner becomes a record in [reach](work-records/reach.md).

## Events

All at the next event schema version.

| Event                   | Fields                                                                                                                                                                                                                                                         | What fails without it                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `plan.work.changed`     | `record` (all its fields), `cause`, `by`, `occurredAt`, and `message` (the ID of the owner's message that made it) when there is one                                                                                                                           | There is no record                                                                                        |
| `plan.work.called`      | `itemId`, `revision`, `providerSessionDigest`, `occurredAt`; `fromAgentId` and `textDigest` when the delivered turn carried another agent's words                                                                                                              | A restart cannot tell which calls were delivered, or who sent them                                        |
| `plan.work.undelivered` | `itemId`, `revision`, `code`, `occurredAt`; `stage` and `cause` when the core refused the start                                                                                                                                                                | A turn that cannot start is started again without end                                                     |
| `plan.work.held`        | `agentId`, `workspaceId`, `reason`, `until`, `occurredAt`, and `unordered` for a stop whose order is not known                                                                                                                                                 | Work given to a stopped agent later would start anyway                                                    |
| `plan.work.adopted`     | What was read and written, by kind, and digests of the old sources                                                                                                                                                                                             | Nobody can tell whether the old records have moved                                                        |
| `plan.work.unbacked`    | `agentId`, `workspaceId` (the sender), `named` (agent IDs), `itemId` and `providerSessionDigest` (the turn, or null), `occurredAt`                                                                                                                             | The sender never learns that its `@Name` called nobody                                                    |
| `plan.work.backed`      | `agentId`, `workspaceId` (the sender), `backed` (1 to 16 of `agentId` and `itemId`), `itemId` and `providerSessionDigest` (the turn, or null), `occurredAt`                                                                                                    | No surface can show which hand-over a `@Name` goes with                                                   |
| `plan.work.next`        | `agentId`, `workspaceId` (the agent), `next` (0 to 16 item IDs), `itemId` and `providerSessionDigest` (the turn, or null), `occurredAt`                                                                                                                        | A turn's end cannot tell whether the turn named its next steps ([next steps](work-records/next-steps.md)) |
| `plan.work.waiting`     | `itemId`, `agentId`, `workspaceId` (the worker), `since`, `until`, `ended` (null, `watch`, `timeout`, `turn`, `met`, or `lost`), `revision`, `occurredAt`; `on`, and `exitCode` and `signal` on a run wait's end, for a wait the agent handed Lervo (ADR-0730) | A turn that waits for its own background work, or for a wait it handed Lervo, is sent up by rule 2        |

**Parties.** A record's requester, the party it is with, and the one who made a change are an agent, the owner, or Lervo (`{ "kind": "lervo" }`). Lervo is only ever a requester or holder, never a worker: it asks for work one of its own checks found, takes the result, and closes it or sends it back by that check. A record Lervo holds waits for no one, so it is never in the owner's list. Readers learn Lervo before any writer uses it (ADR-0726 decision 4).

**Names in a turn's messages.** A `@Name` of a team agent in any agent message of the turn is backed only when a work change the sender made in that turn reached that agent: a record assigned, asked of, returned, or handed to it, or a result given to it. A record that only links the two, such as the requester above the sender's work, backs nothing. The backed names go into `plan.work.backed` with their records, and the ADE shows them as hand-overs (rule_5a63f674). The rest go into `plan.work.unbacked`, and the sender's next turn says "`@Name` called nobody". The turn's first `Stop` sends it back once when its last message names an agent its work did not reach. A turn that ends while its command or subagent still runs has its names judged as its words go out, not when it is judged. The rule, the ledger state it reads, and its tests are in [names](work-records/names.md).

**The words a call carries.** A call carries the last words of the turn that made the change that calls, never the latest words of the agent that made it. A call waits while its agent is busy. Until pli_51776478 the core kept one text per agent, the last words of its latest turn, and the record's last change chose whose words went out. Yuna answered Noel's question on pli_e63d7814 with `lervo work return` and "accepted" four times, and Noel never saw the answer. The first answer waited 44 minutes for Noel while Yuna ended 10 turns about other work, so Noel's call carried Yuna's latest words instead. The second was followed, before Noel was free, by Noel's own change that made the record ready, so the call said only "Lervo gives you this work again." The cause was that the words were kept by agent and the last change named the writer, not the change that answered. The work room now keeps a turn's last words, in memory, with each record the turn called: the records its own commands reached, and the records its end changed. It keeps them also when another party changed the record after, before the turn ended. When another agent made the record's last change, a call carries that agent's words once they are kept. Otherwise, as when a change of the called agent's own or the owner's came last, it carries the words of the newest change since the record's last call that another agent made. A call waits while a turn of another agent that changed the record still runs, even when a change of the called agent's own came after it; a call whose words are kept does not wait for a later turn of their writer. It keeps at most 4 changes for each of 256 records, and drops the oldest first. After a restart nothing is kept, so the words are read back from the transcript of the agent that made the record's last change: the message that ends the turn running when the record last changed, or else the last agent message before the next user message. An answer hidden by a later own change is not read back then. The ledger still holds no words. The tests are "an answer that waits for a busy asker" in `apps/cli/test/work-room.test.ts` and the transcript case in `work-room-ports.test.ts`.

`cause` is `assigned`, `added` (an owner message joined it), `done`, `asked`, `answered`, `returned`, `again` (once more), `up`, `ready` (what it waited for ended), `problem`, `stopped` (by the owner), `limited`, `handed`, `dropped`, `gone` (a party was removed), or `closed`. A record keeps its `parentId`, the record it was assigned under, because that says who stands above it.

**Where new work goes.** New work goes under a record only when it is a step of the caller's own work there. The record the caller's turn is for never decides it, because a turn for one record also gives out work for other items (Yuna's item pli_3f9ea79f: on 2026-12-03 such work went under the turn's record four times and kept it from closing). `lervo work assign` and `lervo workspace start --started-by` choose the parent in this order:

1. `--parent <item-id>` names it. It must be a record the caller works on, or one under such a record; the work then goes under the nearest record in that chain that the caller works on. Anything else is refused with `work_parent_not_yours`, and an ID with no record with `work_unknown`.
2. `--reviews <item-id>` puts a review under the nearest record, at or above the work it reviews, that the caller works on.
3. `--after <item-id>` puts the work under the nearest record above the work it waits for that the caller works on.
4. Otherwise the work is a record of its own, with no parent. Nobody stands above it but its requester and the owner, so it may go to an agent that stands above the caller elsewhere. Its result is shown with no open record, so it calls the requester on that record, and it never holds up any other record.

The parent is chosen, and its refusals checked, before the same request is looked for. An open record with the same requester, worker, title, and `doneWhen` is that request only under the same parent; the command then changes nothing. Under another parent it is refused with `work_open_elsewhere`, which names the open record, so a retry that adds `--parent` never passes on a record that still stands alone. The caller drops that record and assigns again.

Under a parent, nobody above it is given work (`work_upward`). When the caller already finished that parent, it waits itself for what it gives out next: the new record still goes under the finished one, and its result, shown with no open record, calls the caller on the new record. It may stay open after the finished record closes. Under work its requester dropped, nothing is assigned (`work_ended`). `lervo plan move` changes only the plan item; a record under the wrong parent is dropped and given again.

**Reviews belong to what they review.** Only a record made with `--reviews <item-id>` reviews that record: its verdict alone approves or stops it (`work_not_approved`). Work under a record is never its review, whatever verdict it gives; a `--problem` it ends with only calls the requester at once. When the requester ends its record, the results under it close with it, each only once its own reviews approve its commit. Until then the end is refused with `work_result_unapproved`, which names that work, not a review of the record. The requester that holds a result may also take it at once with `lervo work done <item-id>`, under the same approvals, and so may whoever rule 2 sent the result up to while it holds it. Lervo offers that holder the result to take, so its `done` is never refused as `work_not_yours` (pli_78fbc400). A result the owner holds is taken for the owner by the requester or any agent above it, as such an agent already sends one back for the owner, so the owner is never left to close a landed result, except one the owner stopped, which only the owner's word ends; the worker and an agent outside that chain are still refused (pli_dbac1f34). A take is accepted and closed, the worker's memory is not written a second time, and the command says "Accepted the result of". Leaving a result that its requester sent back and that went up does not take it: the call says so and the record goes one more step up. `done` with `--problem`, `--approve`, or `--commit` is refused there (`work_take_has_no_verdict`), so a rejection is never read as taking the result; `lervo work return` sends a result back. Before this, a requester could only leave the result to its turn's end, and `done` refused it as `work_not_yours`. One requester that then used `return` sent back a result it meant to take. A turn accepts only the results it was shown, under the same rule: a turn for the owner's words shows none, and words that join a running turn leave it what its call showed. A result under the record that the ending turn was not shown, because it came while the turn ran or the turn was for the owner's words, is shown in a turn of its own once that turn ends (`ready`, urgent), also while other work under the record is open. Which approvals count, and what the requester's call says of them, is in [approvals](work-records/approvals.md). Closing writes `plan.item.closed` with the change itself as its evidence, so no commit or release is asked for. `agent.commitment.*`, `room.mention.*`, and `room.exchange.*` stay readable and are no longer written.

**A result's branch.** `lervo work done --commit <sha> --branch <name>` takes the result only when that branch holds the commit: the local branch, or the remote's copy of it, so `main` also means `origin/main` and `origin/<name>` names it in full. A checkout's local `main` can lag behind the remote or carry Lervo's own unpublished commits, so a merge already on the remote counts (`work_branch_without_commit` otherwise).

**Privacy.** `title` and `doneWhen` pass the sanitizer plan titles pass today. Agents are IDs. Message text stays in the transcripts and is found by its digest. `plan.work.unbacked` holds agent IDs and the turn, never the words. The ledger keeps only the latest list of each agent's conversation, at most 16 IDs, and drops it in the same write that removes the conversation or retires the agent. `plan.work.backed` and `work_mentions` hold agent and item IDs and the turn, never the words. The ledger keeps no state from `plan.work.backed`; it is the turn's record of what its names went with. The ledger keeps, by conversation, the agent and item IDs and times of at most 32 changes that reached an agent since its last turn ended, and drops them when that turn ends, the conversation is removed, or the agent retires.

**Failure meaning.** `work_changed`: the record moved on; the command prints it. `work_upward`: the receiver is above the caller. `work_parent_not_yours`: `--parent` names a record the caller does not work on, nor one under it. `work_open_elsewhere`: the same work is already open under another parent. `work_circle`: the link would be a circle; the command prints it. `work_waits`: open work is under it. `work_not_approved`: not the approved commit; its text names each merge Git did not count as landing it, with its code ([approvals](work-records/approvals.md)). `work_result_unapproved`: work under the record brought a result its own reviews have not approved: none names its commit, a commit its merge landed, or no commit. `work_unreachable`: no session took the call yet. `work_unchecked`: the records could not be read; the turn ends, nothing is closed, and the next turn says so. That turn says no name is unbacked either, because it read nothing (rule_71ba2fb3). A turn end whose names could not be saved is not saved at all, so it is tried again and then shown as `work_turn_unrecorded`; each failed try logs `work_save_failed` with its error to the core's error log ([names](work-records/names.md), "Failure meaning"). Such a turn sends no `work_mentions`, and neither does a turn end the records refused. Its names were not judged, so the ADE draws them as plain mentions, neither linked nor warned (rule_71ba2fb3). A core from before this line sends none either.

**Turns cut off while the app was away.** When the app connects after a sleep or a restart, it names the sessions that run and those it cannot tell. The core counts the running ones as running before it reads anything, so their ends and exits are judged and no call goes to them meanwhile. It then ends each turn it gave out that no named session runs as cut off, which follows rule 2. A repository whose records cannot be read or written at that moment stays owed: it is reported as `work_records_unreadable`, none of its calls goes out, and the core tries it again before it next gives out calls, as when the records change. A session the app named that has ended by then no longer counts as running (pli_16b57b59).

**Reading.** One projection, advanced from its last event and rebuilt when it does not match the store.

**Changed during a turn.** The pre-tool hook also tells a session of a change to its agent's other records, in any conversation ([reach](work-records/reach.md)). For the turn's own record, it reads the record the session's last `plan.work.called` named. When its revision is newer and its last change was by somebody else, and the record was dropped, put aside, closed, handed to another worker, stopped, or is now with another party, the hook adds one line: `Lervo work changed while you work on it:` and the record's line with what became of it. The host's `work-told.json`, beside the launch records, keeps the last change told to each session digest (at most 256 sessions), so each change is told once. The line takes at most 500 ms. A ledger or file that does not read adds no line and never fails the tool call; the change is still shown with the agent's next turn.

## GitHub

What goes away (Haru's inventory of main, 2026-12-02):

| What asks or watches                                                   | Where                                                                                        |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Asking once a minute, and waking                                       | `event-resume*`, `forge-poll`, `commitment-resume`                                           |
| Asking every ten minutes about pull requests and tags                  | `agent-memory-anchor-cycle`, `agent-memory-anchors`                                          |
| Asking at a turn's end, before a wake, and at session start            | `terminal-commitment-gate`, `captured-wake-resident`, `commitment-wait-inputs`               |
| CI results of pull requests; tags of the remote                        | `anchor-probes`                                                                              |
| Reading agents' `gh` commands                                          | `forge-observation*`, `terminal-observation-handler`                                         |
| Pull requests that close or prove a commitment or a memory             | `agent-memory-closure`, `agent-memory-evidence`, `agent-memory-command`, `agent-memory-refs` |
| Closing a plan item by pull request number                             | `plan-ledger-closure`                                                                        |
| Pull request state of waited messages                                  | `room-waited-marks`                                                                          |
| Merges and tags as progress                                            | `room-progress-sources`                                                                      |
| Commands that wait for a pull request                                  | `agent-commitment-command`                                                                   |
| Instructions that tell an agent to use pull requests as ground or wait | `agent-memory-capture-contract`, `agent-memory-turn`, and the prompt of #970                 |
| Pull request state in cleanup                                          | `conversation-sweep*`                                                                        |
| `--observe` in installed settings                                      | `terminal-integration-provider`, `terminal-hook-command`                                     |

**Installed settings.** A line is removed only when the whole command equals what Lervo wrote. Anything else is left and reported, and comments stay. A session still running with the old line gets an empty answer.

**Commitments.** A commitment is no longer recorded: below version 22 the old one is written, from 22 it is refused with `agent_memory_commitment_retired`. Capture from a turn proposes none and ends none; an agent's own `result` still ends one.

**Memory.** Old pull request evidence stays as text, "not checked". Staleness is judged by commits and files here. #975 is closed; its fix for an old turn overwriting newer memory is kept.

**Knowledge publication** by pull request is removed under ADR-0687.

**Not collaboration, and not changed here:** the check for a new version, release and CI scripts, and recognizing `gh pr merge` as a consequential command, which only reads the command.

## Moving old records

| Old record                              | Becomes                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Commitment an agent recorded            | Record: that agent and conversation as worker, the lead as requester, and the lead's move |
| Commitment the AI guessed               | Plan item with no worker, marked as a guess                                               |
| Commitment that waited for GitHub       | As its row above, with the old wait as text                                               |
| Commitment half handed over             | One record, the receiver as worker, when the giver's session wrote the receiver's copy    |
| Owed answer                             | Record "answer <sender>"; the move of the agent that owes it                              |
| Message held by a stopped loop          | Text, shown with its reader's next turn                                                   |
| Plan item, open or closed, all 645 open | Unchanged, no worker                                                                      |
| Assignment                              | Unchanged; it says which files are edited                                                 |
| Unreadable                              | Record of the lead's, naming what could not be read                                       |

The commitments, the owed answers, and the records are in three stores, so one transaction cannot cover them. The order is:

1. **Stop old writes.** The next schema version is activated on the event store and the knowledge store once every reader on the host supports it. From there every process refuses to write commitments and owed answers. A 0.80.0 process cannot write to either store.
2. **Read** all old records again and note a digest of each source. The room's file is copied first, when the core starts and before this process does anything else, and only the copies are read. So an owed answer older than a day moves too, and what a later write of the file drops is not lost. A copy of the same bytes is made once, and none is deleted.
3. **Write** all new records and `plan.work.adopted`, with the digests, in one event store transaction. If number and content do not match what was read, nothing is written.
4. **Check** the digests against the sources once more. A source that changed is read again and what is missing is added. A process of 0.80.0 that still runs can write the room's file after this; the next start copies and moves what it wrote.

**One authority.** The old rules end at step 1, because the new release does not contain them. From there only records decide. An old record that has not moved yet waits; nobody acts on it, so it never has two owners.

**Every repository.** When the core starts, before the move, it upgrades the event history of each registered repository that has no work records yet. It uses the local activation of ADR-0470, which makes a backup first and bypasses no blocker. One that cannot be upgraded calls nobody, stops no other, and is in the owner's list with the reason.

**Messages during the move.** The move runs when the core starts, before it delivers anything. An owner message is kept on disk, with the ID its record takes and the time it was written, before it is given to its session. After step 4 each starts or joins a record (rule 1), in the order it came. It is struck when a turn of its session ended after its record. Agents' messages are text.

**Who sent a delivered turn.** When the core makes a call's turn from another agent's change, it keeps that agent and a digest of the turn's text, white space folded, for the latest 256 turns it made. The call's `plan.work.called` carries them as `fromAgentId` and `textDigest`, `sha256:` and the hex digest. The ledger keeps each digest's agent, and the core link names a delivered turn's sending agent from it alone, live and when it reads a transcript back ([ADE core link](../execution/product-surfaces/ade-core-link.md)); never from the envelope's name, which a session could write itself. A turn that is Lervo's own word, a change of the owner or of the called agent itself, carries neither, and neither does a call the core recorded after a restart that lost what it kept. Such a turn then shows under the name its envelope carries (pli_79b5ffe8).

**When the core refuses an agent's start,** such as `workspace_start_failed`, the session host reports only that code. The core keeps the stage that failed and the code of its cause, per conversation and agent, for five minutes and at most 64 of them, and the call's `plan.work.undelivered` carries them as `stage` and `cause`. A join of that agent there that succeeds since forgets it, and it goes only with a report of the same code, so a later failure for another reason claims no stage. A report that finds none kept claims none either (pli_4754061d).

**When a core stops, or a session's process ends,** each message that was not struck is looked at, but not before the app has said whose turn runs: without that a working agent's message would be taken for one it never got, whatever else the core hears first. It is recorded once, by its ID, also when it joins an open record. It changes nothing the owner did after it: a later message stands for it, and a stop that came after it holds, so its record waits for the owner. What came later is decided by the order in which things reached the core, never by a clock: when the owner stops an agent or writes to it, each message to it that is still kept is marked on disk first, and only then is the stop or the message recorded. A stop is saved although its mark could not be kept: its `plan.work.held` then carries `unordered`, and no message left from before ends it. A stop counts from when it was pressed, so a message written right after it ends it. If the session's transcript does not show the message, nobody is called for it: its record is `undelivered` with the code `unknown`, a cut-off turn of that record is not started again, and the conversation shows it (`work_message_unsure`) until the owner writes there again. The line carries the first 160 characters, cut between words, because the link takes no value past 256, and the message's number (`message`), by which the app shows one line for it however often the core starts. The app cuts nothing more: it reads the whole message by its number (`message.read`) and folds it when it is long, and only a core without `message.read` leaves it the cut start, which it shows as the core cut it ([ADE design system](../execution/product-surfaces/ade-design-system.md), "Typography").

**Messages the old rules held** start no turn. The move keeps each with its words, read once from its sender's transcript as it moves, in the order it was sent. The prompt hook shows it once with its reader's next turn, at most three and 6,000 characters at a time, and reads nothing but that file. One whose words could not be read is shown as a line that says so.

**If the move fails,** the kept messages go out and new work goes on as records. The old records stay where they are, the owner's list says what has not moved and why (`work_records_unmoved`), and the next start tries again. A repository that fails stops no other.

| Code                          | What has not moved                                                   |
| ----------------------------- | -------------------------------------------------------------------- |
| `work_records_inactive`       | This repository's event writer is older than work records            |
| `work_adoption_mismatch`      | What would be written was not what was read, so nothing was written  |
| `work_adoption_sources_moved` | The old records changed three times while they were read             |
| `work_move_failed`            | A store of this repository could not be read or written              |
| `old_room_unreadable`         | A copy of the room's file that cannot be read; the other copies move |
| `old_room_uncopied`           | The room's file as it is now: it could not be copied                 |
| `work_arrivals_unreadable`    | Not old records: the owner's messages of a file that was set aside   |
| `work_move_unreadable`        | Not known: what the last start left could not be read                |
| `old_messages_unkept`         | The held messages                                                    |
| `old_conversation_unknown`    | Old records of conversations no repository of this host has          |
| `launch_records_unreadable`   | Everything: without launch records no conversation has a lead        |
| `repositories_unreadable`     | Everything: the list of repositories could not be read               |

**Files.** All are beside the launch records and private. `work-arrivals.json` holds the owner's messages that are not known to be with their agent: ID, session, time, and the words, which are kept only until then. Bytes that are not such a file are set aside as `work-arrivals.json.unreadable.<time>`, never written over, a new one is begun, and the owner's list says so (`work_arrivals_unreadable`). A file that could not be read for another reason, such as its permissions, stays where it is, the next start reads it, and a stop meanwhile is recorded as `unordered`. It holds at most 256 and drops none for a new one: past that a message goes to its agent as it is, and the conversation says so when it has no record. `old-room/` holds the copies of the room's file, without message text. Whoever takes a repository back to its backup from before version 22 first moves `old-room/` aside: otherwise a later move makes records again of answers that were given meanwhile. `old-room-messages.json` holds each held message's sender, reader, time, and the digest that finds it. `work-move.json` holds what has not moved, and since when.

A stop at any point is continued from step 1. An ID comes from the old record's ID, so twice is the same. Nobody is called: records show with each agent's next turn, and in the lead's and owner's lists at once. Nothing old is deleted.

## Size

Lines of the files named, counted on main at `1d9460794`. Parts of some files stay, so "removed" is an upper bound; #978 alone, on item 5 and parts of 2 and 3, removes 6,731 lines and adds 846.

| #     | Source removed, at most | Tests removed, at most |
| ----- | ----------------------- | ---------------------- |
| 1     | 1,863                   | 976                    |
| 2     | 1,595                   | 719                    |
| 3     | 953                     | 1,081                  |
| 4     | 212                     | 154                    |
| 5     | 3,778                   | 3,619                  |
| 6     | 1,519                   | 1,667                  |
| 7     | 47                      | 0                      |
| Total | 9,967                   | 8,216                  |
| Added | about 1,500 (estimate)  | about 1,500 (estimate) |

Of item 6 the checks of local Git stay. The pull request must remove more than it adds.

## Turns started on 2026-12-02

860 turns were started by a teammate's message or by Lervo between 00:00Z and 09:36Z. Every 11th, 78 in all, was read and labelled by hand. [The list of the 78](../../evidence/operations/started-turns-2026-12-02.md) has no labels, so that Orin can label them alone.

| The turn was started by                                           | Before | After                                                                |
| ----------------------------------------------------------------- | ------ | -------------------------------------------------------------------- |
| Work given, a result, a question, sent back, or a wait that ended | 52     | 45 to 52: at most 7 were results that could wait for the others      |
| An acknowledgement, copy, correction, or status                   | 17     | 0                                                                    |
| "Lervo stopped a loop"                                            | 5      | 0                                                                    |
| Lervo's retry of a change check, outside this design              | 4      | 4                                                                    |
| Rule 2: the same agent once more                                  | 0      | 5 to 7: given work, ended with no result, question, or work under it |
| Total                                                             | 78     | 54 to 63                                                             |

That is 19% to 31% fewer, before the sample's own error of about 10 points. Two rows are ranges because the text does not settle them. In 9 more turns the agent answered that the work was already done. The record would show that to the sender; that effect is not in the total.

Turns the owner started are not among the 860. Of the owner's 44 in this project, 16 only asked what the team was doing or told it to go on. Rules 1 and 2 are for those. How often an agent will forget to say a short answer is done is not known, and is not in the total.

## Tests

1. **Real work.** Before any release, several agents do real work with the new build: assign, work, review, send back, approve, land, and one that stops early.
2. **Acknowledgements.** The loop of 00:11Z ends at its first answer. The 20 wrong stops do not happen.
3. **Random commands.** 10,000 sequences, two processes writing, one killed at every write: `with` is always one side, no circle, nothing goes upward, every open record reaches an agent or the owner, and one conversation works on each.
4. **Restart and lost notices** in every state: each call is delivered once. A turn cut off while the records could not be read is ended once they can be, before any call of that repository goes out.
5. **No GitHub.** Every test runs with a `gh` that fails the test when started, network sockets refused, and no remote. A second test reads the imports: no module of this flow or of memory reaches the forge.
6. **No polling.** No timer while nothing changes (ADR-0602), except the reset time of a usage limit and the deadline of a [wait](work-records/waits.md).
7. **Moving** a copy of this Mac's stores, with a write and an owner message during each step, and a kill after each: number and content match, twice is the same, no turn starts. No release is made before this copy has moved without a failure.
8. **Several things at once.** The owner gives several pieces of work in one message and does not speak again: all are done.
9. **A short question** uses one turn, and the count of forgotten "done" is reported.
10. **Rule 2.** An agent that stops, a requester that stays silent, a question asked twice, and a result sent back twice with nothing new each go up, and end in the owner's list. An empty commit and a merge change nothing in that. A second send-back that names the worker's new fix with `lervo work return --commit` stays with the worker; one that names a commit holding nothing new is refused with the reason, and only a send-back without `--commit` goes up. A turn end on a record that waits for an approval its holder must open, for its approved commit to land, or, for its worker, for another record is not judged at all ([what a record waits for](work-records/observed-waits.md), ADR-0737). The command that sends a record up says so, naming the agent and its conversation ("Sent … one step up to …"), and never "Gave back": a requester that read "Gave back" took the reviewer to have its record while it had gone to the same agent in the parent conversation (pli_dc3a7f4a).
11. **Work without a commit** closes with what really ended it, the final message, and no commit or release is asked for.
12. **Work given to oneself** closes without a call.
13. **Nearly the same request** makes a second record; an identical one does not.
14. **The owner's stop.** Nothing starts for that agent in that conversation, also after a restart and when a result under it arrives, until the owner writes there.
15. **A usage limit** in a turn, in the turn given once more, and for every agent at once: no record moves up, and each is started once at the reset, also after a restart. With no reset time nothing starts, and the owner's list shows why. A normal answer of the same agent, in any conversation, ends all its usage-limit holds at once, before the reset time the limit named: on 2026-12-06 a weekly limit cleared within a minute while two held sessions waited 15 hours for the named reset (pli_c052de13). A cut-off or failed answer, another agent's answer, and the owner's stop change nothing in that. A change that leaves a record with a held agent says so: `lervo work assign`, `return`, `ask`, and `done` name the hold, why, and until when the call waits, and with `--json` the answer carries `heldTarget`.
16. **Settings.** A user's command on the same line, in the same group, and a comment all survive byte for byte.
