# ADR-0700: Call agents only when work changes

Status: `proposed`
Decision date: 2026-12-02
Replaces, once accepted: [ADR-0696](../conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md), [ADR-0697](../conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md)
Amends, once accepted: [ADR-0563](../../foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md), ADR-0693 (commitments), ADR-0695 (cleanup), ADR-0698 (send limits), [Lervo ADE rooms](../../../specifications/execution/product-surfaces/ade-rooms.md) "Routing" and "Bounds"

## Context

A name in a message wakes an agent today, and its answer wakes the sender. Most of what followed was built to contain that: counting messages, stopping loops, a resume line typed into the chat, refusing to let a turn end, guessing promises with an AI call, and asking GitHub once a minute whether anything moved. Each caused new faults. "Who holds what" is also kept in four places that disagree: owed answers, plan items, commitments, and assignments.

## What this must achieve

The owner's words are the pass conditions.

| The owner said                                       | How this design does it                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| "Finish what you are told once, without being woken" | Work passes to the next agent by itself; point 1 of "Not decided" is still open |
| "Do not patch it with monitors"                      | Nothing watches or asks. A change is delivered when it is recorded              |
| "Do not repeat the same words"                       | An acknowledgement calls nobody, so it cannot be answered                       |
| "Coordinate well"                                    | One record per piece of work, and one agent whose move it is                    |
| "Working by pull requests makes no sense"            | No part of this calls GitHub                                                    |
| "Do not only remove; design the architecture"        | One rule (below) replaces seven mechanisms                                      |

## Decision

**Text never calls an agent. A change to a work record does.**

| What happened                                              | Who is called                                   |
| ---------------------------------------------------------- | ----------------------------------------------- |
| Work was assigned                                          | The new worker                                  |
| A result was given                                         | The requester, once                             |
| A turn ended without a result: a question, a block, a stop | The requester, once                             |
| The requester answered, or sent the work back              | The worker                                      |
| The last thing a record waited for ended                   | Whoever's move it now is                        |
| Anything else that is written                              | Nobody. It is shown with the reader's next turn |

The owner's own messages go straight to the agent, as today.

### The record

It is today's plan item, made wider, in the same event store.

| Field                 | What fails without it                                                |
| --------------------- | -------------------------------------------------------------------- |
| `title`, `doneWhen`   | The worker cannot tell what is asked or when it is finished          |
| `requester`, `worker` | Nobody knows who gets the result, or who does the work               |
| `with`                | Nobody knows whose move it is. It is always exactly one of those two |
| `after`               | Finished work cannot start the next                                  |
| `result`              | An approval is not tied to one commit                                |

`requester` and `worker` name an agent **and its conversation**, so two conversations of one agent never do the same work. `result` holds `commit`, `branch`, and `verdict` in fields of their own; nothing is read out of text. A record is open, done, or cancelled. There are no kinds: a review is work assigned to the reviewer, and its result has a verdict. Work put aside goes back to a plain plan item with no worker.

**One turn is for one record.** Lervo starts a turn because it is that agent's move, and knows for which record. Work assigned in that turn is added to the record's `after`, so a record with open work under it waits and nobody is called about it. An agent with several records gets them one at a time, oldest first.

### The four commands

The agent writes its message as always; the command says only what changed.

- **`lervo work assign`** gives work to an agent, or to oneself. The same work asked of the same agent twice is shown as the record that exists, and no second one is made.
- **`lervo work done`** gives the result, with a commit or without. The requester is called once. When that turn ends and the requester did not send it back, the record closes. Accepting needs no command and no reply.
- **`lervo work return`** answers a question, or sends a result back.
- **`lervo work drop`** cancels, or puts aside. What waited for it goes on.

**A turn that ends without a result** gives the record to the requester, marked unfinished, with the worker's last message. That is also how a question is asked and how a block is told. Silence never closes it. Lervo does not refuse the end of a turn. If the requester also ends its turn without deciding, its own record goes to its requester, and so on up to the owner's list. A turn with a command still running in the background has not ended.

**The owner's message** makes a record held by the agent that received it. No AI decides that. The reply is its result, unless it has work under it: then it stays open until that ends.

**Reviewed work** is done with exactly the approved commit. Landing it is a separate record.

**Checks outside Lervo.** Nothing waits for them. An agent ends its work before the check, having run what it can here. A check that fails later is new work.

**Late messages.** A call shows the record as it is now, above the text.

### Why talk cannot loop

1. Text calls nobody. Agreeing, thanking, and "nothing to do" end there.
2. An agent cannot assign work to anyone above it: the requester of its record, that requester's requester, and so on. Assignments only go down, and cannot come back around.
3. Records cannot wait for each other in a circle. A command that would make one is refused and shows it. The check is in the write itself.

Nothing is counted.

### Nothing lost, never two owners

- Every change names the revision it was made from; one made from an old copy is refused. Assigning on is one write, so there is never a moment with two workers or none.
- A conversation with open records cannot be closed by an agent. When the owner removes one, or an agent retires, its records go to their requesters in that same write; if the requester is gone too, to the conversation's lead.
- Records are events, so a restart loses nothing. A call's ID comes from the record and its revision, so it is delivered once. A turn cut off by a restart is given once more; cut off again, it goes to the requester.
- Committing the event notifies the core (ADR-0602). Each notice, and each start, looks at **all** calls not yet delivered, so a missed notice is made up by the next. There is no timer. A call no session can take waits until one starts, and the owner's list shows it.

## The seven items

Each is a plan item under `pli_cedc79fa6469eb5a69692e0f`.

| #   | Removed                                                                                                    | In its place                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Counting messages and stops, held exchanges, the typed resume line, the hourly send limit and "3 in a row" | Nothing                                                                                                               |
| 2   | The AI guess of promises, its check, and waking the holder                                                 | Nothing                                                                                                               |
| 3   | Refusing the end of a turn                                                                                 | Unfinished work goes to the requester                                                                                 |
| 4   | Waking by name, owed answers, progress turns                                                               | The table of calls                                                                                                    |
| 5   | Everything in "GitHub" of [work records](../../../specifications/knowledge/work-records.md#github)         | Nothing                                                                                                               |
| 6   | Pull request state, quiet times, the hourly sweep                                                          | An agent's conversation can go when its records have closed and Git holds its work here; the owner's when they say so |
| 7   | The count of open items, and six unrelated ones, in every turn                                             | The records whose move is that agent's. None: no line                                                                 |

Sizes are in [work records](../../../specifications/knowledge/work-records.md#size).

## Not decided

1. **An agent that stops early on the owner's work.** Without refusing the end of a turn, its record goes to the owner's list, and the owner has to speak again. That breaks the first pass condition. Proposed: when an agent took the owner's work as a record of its own and its turn ended without a result, Lervo gives it that record once more, and only then shows it to the owner. A plain reply to the owner is never sent back. The cost is at most one turn for each such stop.
2. **Asking about a name.** The question before a turn ends ("is this work, or only text?") would have met 14 of 78 messages today, against 22 turns saved. That is often enough to be a patch itself. Proposed: ask nothing. The sender's next turn says "`@Name` called nobody". A sender that expected an answer has no work under its record, so its record goes to its requester at once.
3. **A question and its answer, forever, on one record.** Agents' turns have no budget to stop it; the only limit today is the message count of item 1. Proposed: no limit, and the owner's list shows how often a record changed sides.
4. **Memory.** Item 2 stops promises. The same AI calls also record decisions and owner feedback, so they remain. Whether they should is a separate decision.

## Consequences

- An agent must write what "finished" means before it can give work away.
- A request written only as text reaches nobody until its reader works again. This changes what "agents mention each other directly" means: they still assign directly, but a name alone calls nobody.
- Lervo no longer notices that CI failed or a pull request merged.
- Publishing Lervo's knowledge by pull request is not part of collaboration, and it ends with ADR-0687: the code is removed once the repositories have moved to the store. Until a repository moves, it stays there.
