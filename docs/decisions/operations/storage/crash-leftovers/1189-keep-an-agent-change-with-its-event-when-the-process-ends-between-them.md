# ADR-1189: Keep an agent change with its event when the process ends between them

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0205](../../../execution/orchestration/0205-conflict-safe-repository-agent-workforce.md) ("Without an event, the mutation did not commit": an agent change can now stand before its event, which is owed and recorded later)
Related: [ADR-1002](1002-recover-the-initialization-and-organization-locks-and-staged-workforce-writes.md) (what a crash leaves among the workforce files), [ADR-0986](../0986-hold-a-file-lock-through-one-handle-and-the-workforce-lock-in-the-kernel.md) (the lock a change holds)

## Context

A project's agents are in one file, `agents.json`, and the events that say who changed them and how are in the event database. A change writes the file first and records its event after it. When recording fails, the file goes back. When the process ends in between, nothing goes back: the agent is changed, no event says so, and nothing reports it.

Orin killed real processes at the moment the file changed. With 0.111.1, 12 of 12 retired instructions left no event. How often this happens in use is unknown.

## Decision

1. **A change says what it owes before it changes anything.** Under the lock of the agents, it writes the event, the digests of the file before and after, and a new identity for the event to `agents.owed-event.json` beside `agents.json`. It then changes the agents, records the event, and removes the note (`packages/agent-workforce/src/owed-agent-event.ts`).
2. **The next change to the agents settles what an earlier one left.**

   | The agents now                                | Meaning                                                                  | Result                                                                       |
   | --------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
   | As before the owed change                     | The change was never made                                                | The note goes                                                                |
   | As after it                                   | The change was made                                                      | Its event is recorded, with its own time, before the event of the new change |
   | Neither, or the note does not read            | Another version changed the agents meanwhile, so the answer is not known | The new change is refused once with `agent_event_unknown`, and the note goes |
   | As after it, and the event cannot be recorded | The event is still owed                                                  | The new change is refused with `workforce_write_failed`, and the note stays  |

3. **An event with an identity is recorded once.** A recorder that finds the identity in the store adds nothing. The CLI and the resident write different schema versions, so they compare the identity and not the content.
4. **A change without a recorder keeps the event owed.** It marks the note as made, because the digests stop matching after it.
5. **`agent_event_unknown` passes by itself.** The refused change succeeds when it runs again. The step that writes the owner's words on an agent tries them only once, so it treats this code as it treats a busy record: the words wait and are tried again (`packages/repository-knowledge-runtime/src/instruction-capture-agent-instruction-change.ts`). Otherwise they would become a rule for every agent, or be dropped.
6. **A recorder that takes only its own event says so,** with `eventRecording: "caller_receipt"`. Hiring a supervised worker records two events under a receipt and reconciles them itself. It writes no note, and it is not handed another change's event.
7. **Every change to the agents goes through `changeAgentRegistry`.** Ten callers had each repeated the same write.

## Alternatives

- **Record the event first.** A process that ends in between would then leave an event for a change nobody made, which is worse to read than a missing one.
- **Keep the event inside `agents.json`.** One write would do. But every version that reads the file would have to keep a field it does not know, and the event would stay in a file that each listing reads.
- **Compare the agents with the events on each read.** That finds a missing event but cannot say what it was, and its cost grows with the history.
- **Do the same for assignments.** Some of their recorders accept only the event of their own change, so an owed event could block an assignment until another kind of change came. Nobody has reported a missing assignment event.

## Consequences

- A change to the agents writes and removes one more small file. In the built package at load 45 to 56, 200 changes with the note took 37.2 ms at p50 and 91.2 ms at p95, and 200 without it, alternating, took 26.0 ms and 71.9 ms. A listing reads nothing more. Tool calls change no agent.
- **Until the next change to the agents, a missing event stays unreported.** The note is there, but nothing shows it.
- **Assignments and conversation leases still have the gap.** They write a file and then record an event, as before.
- **An event that this version can never record stops every change that has a recorder.** Versions of today have no such event. It would take a later version that adds an event type, a process of it that ends midway, and a return to this version. Each change is then refused with `workforce_write_failed`, which names the event and the file. The later version records it. Without that version, moving the file away ends the refusals, and the event is lost.
- The note holds what the event holds. The words of an instruction are in neither.
- An older version that runs beside this one ignores the note. That is the case that ends in `agent_event_unknown`.

## Verification

- `packages/agent-workforce/test/owed-agent-event.test.ts` puts the files back as a process leaves them at each moment, and covers each row of the table, a change without a recorder, and a recorder that takes only its own event. `apps/cli/test/workforce-events.test.ts` and `packages/repository-knowledge-runtime/test/workforce-event.test.ts` cover both recorders on a real store. `packages/repository-knowledge-runtime/test/instruction-capture-agent-instruction.test.ts` covers the words of the owner that wait and then reach their agent, added and replaced.
- 15 faults were planted one at a time, and each failed a test. One more showed a condition that no case could reach; the condition was removed.
- Real processes, built packages, 12 rounds at each of three moments (the note written, the agents changed, the note removed), 35 of 36 killed: 12 changes had no event right after the kill, and none after the next change. No event was recorded twice, and none for a change that was not made.
- The reviewer killed processes at 18 points of a change, and in 69 of 87 scenes also the change that settles it: 25 events were missing right after a kill, none after the next change, and none came twice or out of order.
- Not seen: the installed CLI, a power loss, and how often this happens in use.
