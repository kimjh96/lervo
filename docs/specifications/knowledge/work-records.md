# Work records: events, removals, the move of old records, and tests

Status: `planned`
As of: 2026-12-03

The contract of [ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md). The commands are in [work commands](work-records/commands.md), and how conversations close in [closing](work-records/closing.md).

## Events

All at the next event schema version.

| Event                   | Fields                                                                                                                                                      | What fails without it                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `plan.work.changed`     | `record` (all its fields), `cause`, `by`, `occurredAt`, and `message` (the ID of the owner's message that made it) when there is one                        | There is no record                                      |
| `plan.work.called`      | `itemId`, `revision`, `providerSessionDigest`, `occurredAt`                                                                                                 | A restart cannot tell which calls were delivered        |
| `plan.work.undelivered` | `itemId`, `revision`, `code`, `occurredAt`                                                                                                                  | A turn that cannot start is started again without end   |
| `plan.work.held`        | `agentId`, `workspaceId`, `reason`, `until`, `occurredAt`, and `unordered` for a stop whose order is not known                                              | Work given to a stopped agent later would start anyway  |
| `plan.work.adopted`     | What was read and written, by kind, and digests of the old sources                                                                                          | Nobody can tell whether the old records have moved      |
| `plan.work.unbacked`    | `agentId`, `workspaceId` (the sender), `named` (agent IDs), `itemId` and `providerSessionDigest` (the turn, or null), `occurredAt`                          | The sender never learns that its `@Name` called nobody  |
| `plan.work.backed`      | `agentId`, `workspaceId` (the sender), `backed` (1 to 16 of `agentId` and `itemId`), `itemId` and `providerSessionDigest` (the turn, or null), `occurredAt` | No surface can show which hand-over a `@Name` goes with |

**A name that calls nobody.** The product owner decided on 2026-12-02 that a name without an assignment asks nothing and adds no line to the room. When a turn ends, the core reads the `@Name` mentions of team agents in its last words, outside code. A name is backed when the sender and that agent are both parties of one open record, judged on the records as the turn's own end leaves them. A turn whose end accepts a result, a drop, and a lead's `done` that closes the results under it call nobody they name, so those names are unbacked (Bora, #1003). The parties are its `requester`, `worker`, `with`, `askedOf`, and `handedBy`. A change to a record calls one of them with the last words of the agent that made it, so a hand-over, a question to someone further up, and its answer all reach the named agent. The sender itself is never named, and Lervo's agents are not on the team. The rest are written in `plan.work.unbacked` in the same write as the turn's end, at most 16. The sender's next turn says "`@Name` called nobody", by the name the team has now, or by the ID when the team cannot be read. Every later turn end of the sender writes the event again, so what it kept is replaced. When that turn named nobody, an empty `named` clears it, so the notice is shown with one turn only. A turn that was cut off and is ended when the app comes back clears nothing: it may never have shown the notice, so the turn started again shows it. A sender that still has work goes on by rule 2; nobody else is called.

**A name that shows a hand-over.** The owner's rule_5a63f674 says the conversation adds no line for each hand-over; the agents' own `@Name` mentions show them. The room tells each agent to name the agent it assigns, asks, or returns work to with `@Name` in that turn's last message. In the same write as the turn's end, the names that are backed by the rule above go into `plan.work.backed`, in the order the words first named them, at most 16. Each carries the open record that links the two and changed last. That is the hand-over the turn made, when it made one. When two changed at the same time, the record made later wins. No event is written when no name is backed. Once the end is saved, the core sends the sender's conversation the line `work_mentions` through `core.notices` ([turns the core starts](../execution/product-surfaces/ade-core-link/turns-the-core-starts.md)). It shows nothing. Its parameters are `mention0` to `mention15`, each `<agent ID> <item ID>` of one backed name. It goes only when the last words named another team agent, so a line with no parameters says that every such name is unbacked. It follows the turn's last agent message in that session's conversation, and it ends no turn there. The ADE keeps a backed name as today's pill; opening its record waits for a core command that reads a work record. It draws an unbacked one as the same pill in the failed color, which says when opened that the name was not sent and why ([ADE rooms](../execution/product-surfaces/ade-rooms.md), "The ADE"). A turn that names more than 16 backed agents is cut at 16 in the event and the line. A full line therefore leaves the rest unjudged: the ADE draws a name it leaves out plainly, not in the failed color. The sender's own name and names in code are neither.

`cause` is `assigned`, `added` (an owner message joined it), `done`, `asked`, `answered`, `returned`, `again` (once more), `up`, `ready` (what it waited for ended), `problem`, `stopped` (by the owner), `limited`, `handed`, `dropped`, `gone` (a party was removed), or `closed`. A record keeps its `parentId`, the record it was assigned under, because that says who stands above it.

**Where new work goes.** New work goes under a record only when it is a step of the caller's own work there. The record the caller's turn is for never decides it, because a turn for one record also gives out work for other items (Yuna's item pli_3f9ea79f: on 2026-12-03 such work went under the turn's record four times and kept it from closing). `lervo work assign` and `lervo workspace start --started-by` choose the parent in this order:

1. `--parent <item-id>` names it. It must be a record the caller works on, or one under such a record; the work then goes under the nearest record in that chain that the caller works on. Anything else is refused with `work_parent_not_yours`, and an ID with no record with `work_unknown`.
2. `--reviews <item-id>` puts a review under the nearest record, at or above the work it reviews, that the caller works on.
3. `--after <item-id>` puts the work under the nearest record above the work it waits for that the caller works on.
4. Otherwise the work is a record of its own, with no parent. Nobody stands above it but its requester and the owner, so it may go to an agent that stands above the caller elsewhere. Its result is shown with no open record, so it calls the requester on that record, and it never holds up any other record.

The parent is chosen, and its refusals checked, before the same request is looked for. An open record with the same requester, worker, title, and `doneWhen` is that request only under the same parent; the command then changes nothing. Under another parent it is refused with `work_open_elsewhere`, which names the open record, so a retry that adds `--parent` never passes on a record that still stands alone. The caller drops that record and assigns again.

Under a parent, nobody above it is given work (`work_upward`). When the caller already finished that parent, it waits itself for what it gives out next: the new record still goes under the finished one, and its result, shown with no open record, calls the caller on the new record. It may stay open after the finished record closes. Under work its requester dropped, nothing is assigned (`work_ended`). `lervo plan move` changes only the plan item; a record under the wrong parent is dropped and given again.

**Reviews belong to what they review.** Only a record made with `--reviews <item-id>` reviews that record: its verdict alone approves or stops it (`work_not_approved`). Work under a record is never its review, whatever verdict it gives; a `--problem` it ends with only calls the requester at once. When the requester ends its record, the results under it close with it, each only once its own reviews approve its commit. Until then the end is refused with `work_result_unapproved`, which names that work, not a review of the record. A turn accepts only the results it was shown, under the same rule: a turn for the owner's words shows none, and words that join a running turn leave it what its call showed. A result under the record that the ending turn was not shown, because it came while the turn ran or the turn was for the owner's words, is shown in a turn of its own once that turn ends (`ready`, urgent), also while other work under the record is open. An approval approves a commit when it names that commit, or names a commit that the result's merge commit merged in. An approval that names no commit approves only the first result the work is given after it; the ledger counts the results each record was given and, for each verdict, how many came before it, so order decides, never a clock. A fix given after that result, such as one after a send-back, needs a new verdict. From 0.81.1 `lervo work done --approve` names its commit with `--commit` unless the reviewed result has no commit, so new approvals always name one. Git says what a merge merged in: the CLI reads the parents after the first of each result's merge commit at the turn end, at `lervo work done`, and for the call, and passes them to the rules as `landed`; nothing is stored. A commit Git cannot read lands nothing. An approval of another commit, such as one from before a fix, still does not count. The call names every approval beside the result's commit ("Orin approved without naming a commit", "Orin approved <commit>, which it lands"), and a result that still does not close says which review it waits for, so the requester sends it back, asks for that review again, or drops it. Closing writes `plan.item.closed` with the change itself as its evidence, so no commit or release is asked for. `agent.commitment.*`, `room.mention.*`, and `room.exchange.*` stay readable and are no longer written.

Before 0.81.1 only an approval naming the result's commit itself counted. A reviewer may end a review before the work has a commit, which the CLI accepts without `--commit`, and workers give the merge commit that landed the approved one. Neither ever matched, so such a result could not close. It sat with its requester, the turn end skipped it without a word, and each later turn for the owner's words showed it again (pli_a5c467f2: nine of Yuna's results, from 04:12Z). Yuna dropped all nine at 10:42Z, before this fix shipped. Replaying a normal turn end on the ledger as it stood just before then closes seven of them, five whose approval named no commit and came before their only result, and two whose merge landed the approved commit. Two stay open as the rule says: a reviewer approved a commit before a later fix, and the call now names that review.

**Privacy.** `title` and `doneWhen` pass the sanitizer plan titles pass today. Agents are IDs. Message text stays in the transcripts and is found by its digest. `plan.work.unbacked` holds agent IDs and the turn, never the words. The ledger keeps only the latest list of each agent's conversation, at most 16 IDs, and drops it in the same write that removes the conversation or retires the agent. `plan.work.backed` and `work_mentions` hold agent and item IDs and the turn, never the words. The ledger keeps no state from `plan.work.backed`; it is the turn's record of what its names went with.

**Failure meaning.** `work_changed`: the record moved on; the command prints it. `work_upward`: the receiver is above the caller. `work_parent_not_yours`: `--parent` names a record the caller does not work on, nor one under it. `work_open_elsewhere`: the same work is already open under another parent. `work_circle`: the link would be a circle; the command prints it. `work_waits`: open work is under it. `work_not_approved`: not the approved commit. `work_result_unapproved`: work under the record brought a result its own reviews have not approved: none names its commit, a commit its merge landed, or no commit. `work_unreachable`: no session took the call yet. `work_unchecked`: the records could not be read; the turn ends, nothing is closed, and the next turn says so. That turn says no name is unbacked either, because it read nothing (rule_71ba2fb3). A turn end whose names could not be saved is not saved at all, so it is tried again and then shown as `work_turn_unrecorded`. Such a turn sends no `work_mentions`, and neither does a turn end the records refused. Its names were not judged, so the ADE draws them as plain mentions, neither linked nor warned (rule_71ba2fb3). A core from before this line sends none either.

**Reading.** One projection, advanced from its last event and rebuilt when it does not match the store.

**Changed during a turn.** The pre-tool hook reads the record the session's last `plan.work.called` named. When its revision is newer and its last change was by somebody else, and the record was dropped, put aside, closed, handed to another worker, stopped, or is now with another party, the hook adds one line: `Lervo work changed while you work on it:` and the record's line with what became of it. The host's `work-told.json`, beside the launch records, keeps the last change told to each session digest (at most 256 sessions), so each change is told once. The line takes at most 500 ms. A ledger or file that does not read adds no line and never fails the tool call; the change is still shown with the agent's next turn.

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

**When a core stops, or a session's process ends,** each message that was not struck is looked at, but not before the app has said whose turn runs: without that a working agent's message would be taken for one it never got, whatever else the core hears first. It is recorded once, by its ID, also when it joins an open record. It changes nothing the owner did after it: a later message stands for it, and a stop that came after it holds, so its record waits for the owner. What came later is decided by the order in which things reached the core, never by a clock: when the owner stops an agent or writes to it, each message to it that is still kept is marked on disk first, and only then is the stop or the message recorded. A stop is saved although its mark could not be kept: its `plan.work.held` then carries `unordered`, and no message left from before ends it. A stop counts from when it was pressed, so a message written right after it ends it. If the session's transcript does not show the message, nobody is called for it: its record is `undelivered` with the code `unknown`, a cut-off turn of that record is not started again, and the conversation shows it (`work_message_unsure`) until the owner writes there again. The line carries the first 160 characters, cut between words, because the link takes no value past 256, and the message's number (`message`), by which the app shows one line for it however often the core starts.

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
4. **Restart and lost notices** in every state: each call is delivered once.
5. **No GitHub.** Every test runs with a `gh` that fails the test when started, network sockets refused, and no remote. A second test reads the imports: no module of this flow or of memory reaches the forge.
6. **No polling.** No timer while nothing changes (ADR-0602), except the one reset time of a usage limit.
7. **Moving** a copy of this Mac's stores, with a write and an owner message during each step, and a kill after each: number and content match, twice is the same, no turn starts. No release is made before this copy has moved without a failure.
8. **Several things at once.** The owner gives several pieces of work in one message and does not speak again: all are done.
9. **A short question** uses one turn, and the count of forgotten "done" is reported.
10. **Rule 2.** An agent that stops, a requester that stays silent, a question asked twice, and a result sent back twice with nothing new each go up, and end in the owner's list. An empty commit and a merge change nothing in that. A second send-back that names the worker's new fix with `lervo work return --commit` stays with the worker.
11. **Work without a commit** closes with what really ended it, the final message, and no commit or release is asked for.
12. **Work given to oneself** closes without a call.
13. **Nearly the same request** makes a second record; an identical one does not.
14. **The owner's stop.** Nothing starts for that agent in that conversation, also after a restart and when a result under it arrives, until the owner writes there.
15. **A usage limit** in a turn, in the turn given once more, and for every agent at once: no record moves up, and each is started once at the reset, also after a restart. With no reset time nothing starts, and the owner's list shows why.
16. **Settings.** A user's command on the same line, in the same group, and a comment all survive byte for byte.
