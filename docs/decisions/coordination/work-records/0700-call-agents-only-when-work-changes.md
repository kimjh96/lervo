# ADR-0700: Call agents only when work changes

Status: `proposed`
Decision date: 2026-12-02
Replaces, once accepted: [ADR-0696](../conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md), [ADR-0697](../conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md)
Amends, once accepted: [ADR-0563](../../foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md), ADR-0693 (commitments), ADR-0695 (cleanup), [Lervo ADE rooms](../../../specifications/execution/product-surfaces/ade-rooms.md) "Routing" and "Bounds"

## Context

A name in a message wakes an agent today, and its answer wakes the sender. Most of what followed was built to contain that: counting messages, stopping loops, a resume line typed into the chat, refusing to let a turn end, guessing promises with an AI call, and asking GitHub once a minute whether anything moved. Each one caused new faults.

"Who holds what" is also kept in four places that disagree: owed answers, plan items, commitments, and assignments.

## What this must achieve

The owner's words are the pass conditions.

| The owner said                                       | How this design does it                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| "Finish what you are told once, without being woken" | Work passes to the next agent by itself. Nobody has to remember to call |
| "Do not patch it with monitors"                      | Nothing watches or asks. A change is delivered when it is recorded      |
| "Do not repeat the same words"                       | An acknowledgement calls nobody, so it cannot be answered               |
| "Coordinate well"                                    | One record per piece of work, one agent it is with                      |
| "Working by GitHub pull requests makes no sense"     | No part of this calls GitHub                                            |
| "Do not only remove; design the architecture"        | One rule (below) replaces seven mechanisms                              |

## Decision

**Text never calls an agent. A change to a work record does.**

| What happened                                               | Who is called                                   |
| ----------------------------------------------------------- | ----------------------------------------------- |
| Work was assigned or handed over                            | The new holder                                  |
| A result was given                                          | The requester, once                             |
| A question, its answer, or work sent back                   | The other side of that record                   |
| A turn ended with its work unfinished                       | The requester, once                             |
| The last thing a record waited for ended, done or cancelled | The agent that waited                           |
| Anything else that is written                               | Nobody. It is shown with the reader's next turn |

The owner's own messages go straight to the agent, as today.

### The record

The record is today's plan item, made wider. It stays in the project's event store; there is no new store.

| Field       | Meaning                                                                    |
| ----------- | -------------------------------------------------------------------------- |
| `title`     | One line                                                                   |
| `doneWhen`  | One line: when it is finished. Required to assign                          |
| `requester` | The agent or the owner that asked                                          |
| `holder`    | The one agent that does it                                                 |
| `with`      | Whose move it is: the holder or the requester                              |
| `parent`    | The record the requester was working on when it assigned this one          |
| `after`     | Records that must end first                                                |
| `result`    | Commit, if any; verdict, if it was a review; a digest of the final message |

**One turn is for one record.** Lervo starts a turn because a record is with that agent, and knows which. A record that has open children, or open records in `after`, waits; nobody is called about it until they end. A holder with several records gets them one at a time, oldest first.

There is no separate kind for reviews. A review is work assigned to the reviewer, and its result carries a commit and `approve` or `return`.

### How it moves

`lervo work assign`, `done`, `ask`, `return`, `hand`, `take`, and `cancel` are the whole set. The message the other side receives is what the agent wrote in that turn; the command only says what changed.

- **Done.** The holder gives a result, with a commit or without. The requester is called once with it. If that turn ends and the requester did not send it back, the record is closed. So accepting needs no command and no reply.
- **Not done.** When a turn ends and its record was not finished, handed over, asked about, or left waiting on other records, the record goes to the requester, marked unfinished, with the holder's last message. Silence never closes it. Lervo does not refuse the end of the turn. A turn with a command still running in the background has not ended.
- **The owner as requester** is not called; the reply is on the owner's screen. The record stays in the owner's list until it is done or the owner cancels it.
- **Reviewed work** is done with exactly the commit that was approved. Any other commit is refused, and the review is sent back to the reviewer for the new one. Landing the commit is its own record, held by whoever lands.
- **A child is open**, so its parent cannot be done.

### Why talk cannot loop

1. Text calls nobody, so agreeing, thanking, and reporting "nothing to do" end there. The loop of 00:11Z on 2026-12-02 ends at its first answer.
2. An agent cannot assign or hand work to anyone above it: the requester of its record, that requester's requester, and so on. Its question goes on the record it already has. So assignments only go down, and cannot come back around.
3. Work is not handed to an agent that held it before.
4. Links between records cannot form a circle. A command that would make one is refused and shows it.

Nothing is counted. One exchange stays possible: a question and its answer, back and forth, on one record (see "Not decided").

### Nothing lost, never two owners

- `with` always names one side, and an agent that retires gives its records to their requesters in the same write. A record whose requester retired goes to the conversation's lead.
- Every change names the revision it was made from. A change made from an old copy is refused, so a hand-over is one write with no moment of two holders or none.
- Records are events, so a restart loses nothing. Each call has an ID made from the record and its revision. At start, calls that were not delivered are delivered, and a call that was delivered is not repeated. A turn cut off by a restart is given once more; cut off again, it goes to the requester as unfinished.
- Committing the event notifies the core through the change channel (ADR-0602). There is no timer. When no session can take a call, it waits until one starts, and the owner's list shows it.

## The seven items

Each is a plan item under `pli_cedc79fa6469eb5a69692e0f`.

| #   | Item           | Removed                                                                                                                                                                               | In its place                                                                                                                               |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `pli_2dededa6` | The loop count, the window of 48, the depth of 24, held and paused exchanges, the typed resume line, the hourly send limit and "3 in a row"                                           | Nothing                                                                                                                                    |
| 2   | `pli_d9348bdc` | The AI guess of promises, its check, and waking the holder                                                                                                                            | Nothing. Work is what was assigned or taken                                                                                                |
| 3   | `pli_12cf7ebd` | Refusing the end of a turn                                                                                                                                                            | Unfinished work goes to the requester                                                                                                      |
| 4   | `pli_10a3f180` | Waking by name, owed answers, progress turns                                                                                                                                          | The table of calls                                                                                                                         |
| 5   | `pli_f42a50db` | The forge poll, the hooks that watch `gh`, pull requests and tags as waits, evidence, or progress, closing an item by pull request number, the instructions that tell agents to do so | Nothing. Commits are read from the local checkout                                                                                          |
| 6   | `pli_be6cc069` | Pull request state, quiet times, the hourly sweep, `lervo workspace done`                                                                                                             | A conversation an agent started can go when its records have all closed and Git holds its work locally. The owner's go when the owner says |
| 7   | `pli_ffd5fb30` | The count of open items, and six unrelated ones, in every turn                                                                                                                        | The records that are with that agent. None: no line                                                                                        |

Knowledge publication still uses pull requests, because that is an owner rule and not part of collaboration.

The modules removed in whole or part are 7,313 lines of source, without tests. What replaces them is estimated at 1,500.

## Not decided

1. **Asking about a name.** The plan was to ask a sender, before its turn ends, whether an `@Name` without an assignment was work. In today's sample, 14 of 78 messages would have met that question. Each question costs more work from the sender, against 22 turns saved. Proposed instead: ask nothing. The sender's next turn starts with "`@Name` called nobody". Until then nothing hides, because a sender that waits for nobody ends its turn with its own record unfinished, which calls its requester.
2. **A question and its answer, forever.** The plan was to use the existing budget. There is none for agents' turns: the only limit today is the message count of item 1. Proposed: no limit in stage 1, and the owner's list shows how often a record changed sides. A limit on spend per record would be a new feature.
3. **Memory.** Removing item 2 stops promises only. The same AI calls also record decisions and owner feedback, so they remain. Results can come from closed records without a call. Whether to stop the rest is a separate decision.
4. **The owner's older request** that an agent finish without being woken was met by refusing the end of a turn. Without that, an agent that stops early is noticed at once, but by its requester. Work the owner gave directly is noticed by the owner.

## Moving old records, stages, tests

Old records move in one transaction, nobody is called by it, and nothing old is deleted. The rules, the events, the measurement, and the tests are in [work records](../../../specifications/knowledge/work-records.md). Stage 1 is everything here; CLI release 2 waits for it. Showing records in the ADE, and naming the record on a path claim, come after.

## Consequences

- An agent must write down what "finished" means before it can give work away.
- Lervo no longer notices that CI ended or a pull request merged. Whoever lands a change looks in its own turn.
- A request written only as text reaches nobody until its reader works again.
