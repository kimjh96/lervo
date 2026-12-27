# ADR-0768: Call the owner's delegate on what the owner holds

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) (who a change calls), [ADR-0765](0765-let-the-owners-delegate-act-on-what-the-owner-holds.md) (Consequences, the call left out of scope), [reach](../../../specifications/knowledge/work-records/reach.md)
Amended by: [ADR-0980](looks/0980-read-only-the-repositories-where-something-may-have-moved.md) (a pass skips a repository at rest, so a failed read is tried again after 30 seconds or another cause)

## Context

On 2026-12-08, 39 open records in this project were held by the owner, and nobody had been called on them for up to five days (pli_487feac0). The event store shows the first change that gave each record to the owner:

| First move to the owner                                                                                                                   | Records |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Rule 2 sent it up past every agent above it (`up`)                                                                                        | 22      |
| A conversation was removed while its lead was gone too, so `retireParty` in `work-record-turns.ts` gave its records to the owner (`gone`) | 9       |
| A question to the owner (`asked`)                                                                                                         | 8       |

The latest change of 33 of them is `gone`. Most were already with the owner when their conversations were removed, and the removal only made the owner their requester. For example, pli_a5d0c5b7 went up to the owner at 05:13:30Z on 2026-12-06, and the removal at 14:51:12Z changed only its requester.

All three paths end the same way: `pendingWorkCalls` calls only the agent a record is with, so a record the owner holds calls nobody. The owner handed product decisions to a product owner agent (owner rules `f4d0` and `efd6`). ADR-0765 lets that agent act on what the owner holds, but it sees such a record only when it runs `lervo work list`. ADR-0765 left the call out of scope.

Giving the records of a removed conversation to some other agent would fix only 9 of the 39, and would ask the core to choose an agent it cannot judge. Those records still belong to the owner's list. What was missing is the turn.

## Decision

### 1. Who is called

A record the owner holds and did not stop calls the owner's delegate, the agent ADR-0765 names. The record stays with the owner. No event, field, or cause is new. The ledger's existing `plan.work.called` keeps the call to once per revision of the record, as for any other call.

A record is not called to the delegate when:

- it is closed, even though the owner held it when it closed;
- the owner stopped it (only the owner's own words start it again);
- the delegate is its worker (a worker never takes its own result, so the delegate's own work that went up waits for the owner);
- its final call was already missed at this revision, as for any other call;
- the delegate's conversation is held, as by a usage limit or because it was removed.

### 2. Where the call goes

The work room reads the project's agents and finds the delegate as `lervo work` does. The call goes to the conversation of the delegate's newest hosted launch that was not retired. When the project has no delegate, or the delegate has no such conversation, nobody is called, as before.

**When the registry is read.** Only in these cases:

- a record the owner holds has a revision with a call to make that the last read did not judge;
- what the read rests on changed since: the agent registry, which a hire, a suspension, a retirement, or a change of role rewrites, or the launch records, which a conversation that starts or is removed rewrites.

Each file is known by its inode, size, and modification time, so a pass that reads nothing again resolves the registry's path and stats two files, and does not read or check the registry. Before review (pli_5858e4bf), the registry was left out, so a delegate suspended or retired after a read was still called, and its answer was refused as `work_not_yours`.

A record that calls nobody at its revision, such as the delegate's own work or any record in a project without a delegate, keeps its revision, so it is judged once and not on every pass. Before review (pli_5858e4bf), such a record made every pass read the registry; on 2026-12-08, pli_792894af, Yuna's own work held by the owner, would have done so.

**When the registry does not read.** That pass makes no call and reports `owner_delegate_unreadable` (rule_71ba2fb3), which means that nobody was called on what the owner holds in that pass. The failed read is not kept, so the next pass reads the registry again, and the record stays in the owner's list meanwhile.

The report carries its code with the error's name and code and those of up to three causes, as for `work_records_unreadable`. The error's message and the repository's path stay out of it, since a read error's message names the file it read. Before pli_bb8bbf91, both reports carried only their code, so the two `work_records_unreadable` lines of 2026-12-08, each just after a core start, could not be told apart or named.

### 3. The order of calls

Calls on what the owner holds come after every call of the delegate's own work. The room starts one turn per conversation at a time, so a long owner list never holds back work given to the delegate.

### 4. What the delegate reads

The call says that the owner holds the work, and why: it stopped, it asks the owner, or the owner stopped it. It names `lervo work done`, `lervo work return`, and `lervo work drop` with the record's ID, and says that what the delegate leaves stays in the owner's list.

The delegate's turn on such a record moves nothing when it ends: Rule 2 judges only the record's own holder, and the record is with the owner. So a delegate that leaves a record is not called on it again until the record changes. Nothing goes up or loops.

Every terminal turn of the delegate also lists what the owner holds, after its own work and under the three commands, as `lervo work list` does. The turn reads the project's agents only when the owner holds an open record it did not stop. A registry that does not read gives the line `owner_delegate_unreadable` instead of the list, never an agent that is not the delegate. Another agent's turn shows none of it.

## Consequences

- The 39 records are called once each when this ships. They need no migration, because the rule reads records as they are.
- A conversation removed while its lead is gone still gives its records to the owner. The delegate is called on them.
- A project without a delegate behaves as before.
- The owner's list still shows every record the delegate leaves. The owner can see what was decided for them, by the "for the owner" mark of ADR-0765.

## Verification

- `packages/repository-knowledge/test/work-record-owner-delegate-calls.test.ts`:
  - A conversation removed after its lead calls the delegate once, and its turn's end moves nothing.
  - A record that changes again calls it again.
  - Work that went up and a question to the owner call it.
  - A stopped record, a closed record, a final missed call, the delegate's own work, a missing delegate, and a held delegate call nobody.
  - The delegate's own work keeps its key from pass to pass, and is called first.
- `apps/cli/test/work-owner-delegate.test.ts`, with the real store, registry, and launch records:
  - The delegate's newest conversation that was not retired is found.
  - The registry is read once for each revision it did not judge, and again after a record, the launch records, or the registry change.
  - A delegate suspended or retired after a read is read again and not called; one made active again is called again.
  - A registry that does not read makes no call, is reported, and is read again on the next pass.
  - The resident's ports report it as `owner_delegate_unreadable`, by its code alone.
  - The call's text names the three commands.
- `apps/cli/test/terminal-work-context.test.ts`:
  - The delegate's turn lists a question to the owner under the three commands and counts it as held by the owner.
  - With nothing the owner holds, the agents are not read.
  - A turn that is not the delegate's shows none of it.
  - A registry that does not read gives `owner_delegate_unreadable`.
