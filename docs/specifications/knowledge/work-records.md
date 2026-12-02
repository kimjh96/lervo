# Work records: events, the move of old records, and verification

Status: `planned`
As of: 2026-12-02

The contract of [ADR-0700](../../decisions/coordination/work-records/0700-keep-one-record-for-one-piece-of-work.md).

## Events, privacy, and failure meaning

All at the next event schema version. Every event carries `itemId`, `revision`, and `occurredAt`.

| Event                        | Other fields                                             | Meaning                                     |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------- |
| `plan.item.assigned`         | `holder`, `requester`, `workspaceId`, `doneWhen`, `by`   | The holder was set or changed               |
| `plan.item.moved`            | `state`, `after`, `by`                                   | The state or what it waits for changed      |
| `plan.item.committed`        | `commits`                                                | The holder's new commits                    |
| `plan.item.review_requested` | `reviewId`, `reviewer`, `commit`                         | A review record opened                      |
| `plan.item.reviewed`         | `reviewId`, `reviewer`, `commit`, `verdict`              | The verdict                                 |
| `plan.item.reported`         | `turnDigest`                                             | A result without its own evidence           |
| `plan.item.accepted`         | `by`, `verdict` (`accepted`, `returned`)                 | The requester's answer                      |
| `plan.item.delivered`        | `deliveryId`, `providerSessionDigest`                    | The turn reached its holder                 |
| `room.mention.settled`       | `mentionId`, `outcome` (`answered`, `handed`, `stalled`) | A request closed                            |
| `plan.work.adopted`          | Counts per kind, read and written                        | Old records moved; records decide from here |

`plan.item.closed` gains `file` and `item` evidence. `agent.commitment.*` events stay readable and are no longer written.

**Privacy.** Titles and `doneWhen` pass the sanitizer that plan titles pass today: one line, at most 240 characters, no secret and no home path. Agents are IDs. Message text stays in the transcripts.

**Failure meaning:**

- `plan_item_changed`: the record moved on since it was read. The command prints it as it is now.
- `plan_item_cycle`: the wait would be a circle. The command prints the circle.
- `plan_item_wait_unnamed`: a block that names no record.
- `review_not_covering`: the landed commit is not what was approved.
- `work_undelivered`: no session took a turn. The owner's list shows it until one does.
- `work_unchecked`: the gate could not read the records. The turn ends, the miss is recorded, and the next turn names it.

## Moving the old records

| Old record                                  | Becomes                                                                             |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Commitment that waits on nothing            | Work, `parked`, same holder, requester the conversation's lead                      |
| Commitment waiting for an agent's answer    | Work, `blocked` on that request                                                     |
| Commitment waiting on a pull request or tag | Work, `parked`, with the old wait kept as text                                      |
| Commitment half handed over                 | One work record, held by the receiver                                               |
| Owed answer                                 | Request; it no longer expires                                                       |
| Open or in-progress plan item               | Unchanged, with no holder, so no gate reads it                                      |
| Closed item, its evidence                   | Unchanged                                                                           |
| Assignment                                  | Unchanged; it says which files are being edited and nothing about who does the work |

- **All or nothing.** One transaction in the event store writes every record and then `plan.work.adopted`, which names how many of each kind it read and wrote. The counts must be equal or nothing is written.
- **One authority at every moment.** Before that event the old gate and the old owed answers decide. After it only records do. No moment has both or neither.
- **Old processes.** The new events need the next event schema version. It is activated only when every reader on the host supports it, so a process from 0.80.0 cannot keep writing the old way beside the new one.
- **Running it twice** changes nothing: a record's ID comes from the old record's ID.
- **Nothing is deleted or rewritten.** The old commitments stay in the knowledge store, readable and inert. Owed answers stay in the routing file until the event is written. If release 2 has to be taken back, they are still there.
- **No flood of turns.** Moved work starts `parked`, and each conversation's lead gets one turn that lists it and chooses what to start. A lead that leaves the list undecided is refused at its `Stop` like any other holder: the list is one work record held by the lead.
- **What cannot be moved**, such as an entry that does not parse or a holder that is not on the team, stops nothing else. It becomes a work record held by the lead, with the reason.

## Review rules

- **Approval is for one commit.** The work finishes with a commit that contains the approved one. When later commits on the branch are not merges from the base, the record names them and the review opens again for the new commit.
- **A merge that rewrites commits.** When the approved commit is not an ancestor, Lervo compares the patch of the approved range with the patch that landed. Equal passes. Anything else is `review_not_covering`: the review opens again, or the requester accepts the difference, which is recorded with its name.
- **Reviewer and holder are different agents.** When the only reviewer retires, the record returns to the requester to name another.
- **Several reviewers** are several review records. The work continues when all have answered.

## What GitHub is for

GitHub is where code is pushed. Nothing in this decision calls it. These go away:

- waking on a pull request, its CI, its reviews, or a tag, and the once-a-minute forge poll;
- closing a commitment because a pull request merged, and pull requests as evidence;
- pull request state in waited messages;
- closing a plan item by pull request number;
- the hooks that watch an agent's forge commands;
- `lervo agent commitment`, and the instructions that tell an agent to record a wait on a pull request.

Two uses stay because they are not this flow: knowledge publication by pull request, which is an owner rule, and the sweep of finished conversations, which works without it.

**The test that fails on a call.** The assign, continue, review, finish, loop, and migration tests run with a `gh` that fails the test when started and with network sockets refused. A second test reads the imports: only the publication modules and the sweep may reach the forge modules or start `gh`.

## Verification of stage 1

1. **Rules over random commands**: one next actor, one holder, no circle. At least 10,000 sequences, with two processes writing at once and a process killed at each write.
2. **Today's records**: the loop that began 00:11Z is stopped. The 20 wrong stops of 2026-12-02 are not. Old turns have no record events, so the replay makes them from each turn's commits, verdicts, and closed items. What it makes is listed in the test, so it can be disputed.
3. **A repository without GitHub**, or any remote: assign, review, return, approve, finish with and without a commit, hand over, block and continue, end to end, with the failing `gh`.
4. **Restart**: the core and the session host are killed in each state, and each ready record is delivered once.
5. **Moving**: a copy of this Mac's stores is moved. Counts match, running it twice is the same, a kill in the middle leaves the old state, and no more than one turn per conversation starts.
6. **Removing a feature shows a gap**: it is written in the room first, and nothing is built in its place.
