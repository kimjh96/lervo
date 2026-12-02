# Work records: events, the move of old records, and tests

Status: `planned`
As of: 2026-12-02

The contract of [ADR-0700](../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md).

## Events

All at the next event schema version, each with `itemId`, `revision`, and `occurredAt`.

| Event                | Other fields                                                                      | Meaning                                     |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| `plan.work.assigned` | `holder`, `requester`, `parent`, `after`, `doneWhen`, `workspaceId`, `by`         | The record has a holder, or a new one       |
| `plan.work.moved`    | `with`, `reason` (`asked`, `answered`, `returned`, `unfinished`, `cut_off`), `by` | It is the other side's move                 |
| `plan.work.result`   | `commit`, `verdict`, `messageDigest`                                              | The holder gave a result                    |
| `plan.work.called`   | `callId`, `providerSessionDigest`                                                 | The call reached its session                |
| `plan.work.adopted`  | Counts by kind, read and written                                                  | Old records moved; records decide from here |

`plan.item.closed` gains the record's result as evidence. `agent.commitment.*`, `room.mention.*`, and `room.exchange.*` stay readable and are no longer written.

**Privacy.** `title` and `doneWhen` pass the sanitizer plan titles pass today. Agents are IDs. Message text stays in the transcripts and is found by its digest.

**Failure meaning.**

- `work_changed`: the record moved on since it was read; the command prints it as it is now.
- `work_upward`: the receiver is above the caller in the chain of requests, or held this work before.
- `work_circle`: the link would be a circle; the command prints it.
- `work_open_children`: children are open.
- `work_not_approved`: the commit is not the one that was approved.
- `work_unreachable`: no session took the call yet; shown in the owner's list.
- `work_unchecked`: the records could not be read. The turn ends, the miss is recorded, and the next turn names it. Nothing is closed on an unchecked turn.

## Reading

Lists are read through one projection, advanced from its last event and rebuilt when it does not match the store.

## Moving old records

| Old record                                      | Becomes                                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| Commitment an agent recorded itself             | Record: same holder, requester the conversation's lead, with the requester |
| Commitment the AI guessed                       | Plan item without a holder, marked as a guess                              |
| Commitment waiting on a pull request, CI or tag | As above, with the old wait kept as text                                   |
| Commitment half handed over                     | One record, held by the receiver                                           |
| Owed answer                                     | Record "answer <sender>", held by the agent that owes it                   |
| Message held by a stopped loop                  | Text, shown with its reader's next turn                                    |
| Plan item, open or closed                       | Unchanged, without a holder                                                |
| Assignment                                      | Unchanged; it says which files are edited, not who does the work           |
| One that cannot be read                         | Record with the lead, naming what could not be read                        |

- **One write.** All records and `plan.work.adopted` are one transaction. If what was read and what would be written do not match in number and content, nothing is written. A stop halfway leaves the old state.
- **One authority.** Before that event the old rules decide, after it only records do. The new schema version is active only when every reader on the host supports it, so 0.80.0 cannot write beside it.
- **Twice is the same.** A record's ID comes from the old record's ID.
- **Nobody is called.** Moved records are shown with each agent's next turn, and the lead's and the owner's lists show them at once.
- **Nothing old is deleted.** If release 2 is taken back, the old records are still there.

## Measurement on 2026-12-02

860 turns were started by a teammate's message or by Lervo between 00:00Z and 09:36Z. Every 11th, 78 in all, was read and labelled by hand by the table of calls. The method judges what each message asked of the agent it woke.

| The woken turn                                                       | Of 78 | Under this decision |
| -------------------------------------------------------------------- | ----- | ------------------- |
| Work given, result, question, sent back, or a wait that ended        | 52    | Called              |
| Acknowledgement, copy, correction, or status                         | 17    | Not called          |
| "Lervo stopped a loop"                                               | 5     | Gone                |
| Lervo's retry of an unfinished check of changes, outside this design | 4     | Unchanged           |

So 22 of 78 turns, 28%, would not start: about 240 of 860. The sample's error is about 10 points either way. In 9 more of the 52, the agent answered that the thing was already done; a record would have shown that to the sender, so at most 40% would not start. That second figure is a guess about behaviour, not a measurement.

14 of the 78 woke an agent by an `@Name` that gave no work. That is the number ADR-0700 uses for the question before a turn ends.

## Tests

1. **Real work.** Several agents do real work in a test conversation with the new build before any release: assign, work, review, send back, approve, land, and one that stops early.
2. **Acknowledgements.** The 00:11Z loop is replayed: it ends at the first answer. The 20 wrong stops: nothing stops, because nothing can.
3. **Random commands.** 10,000 sequences, two processes writing at once, one killed at every write: one holder, `with` always set, no circle, nothing goes upward, every open record reaches an agent or the owner.
4. **Restart** in every state: each call is delivered once.
5. **No GitHub.** Every test runs with a `gh` that fails the test when started and network sockets refused, in a repository without a remote. A second test reads the imports: only knowledge publication may reach the forge.
6. **No polling.** The idle test of ADR-0602 holds: no timer while nothing changes.
7. **Moving** a copy of this Mac's stores: numbers and content match, twice is the same, a kill halfway leaves the old state, no turn starts.
8. **Size.** The pull request removes more lines than it adds.
