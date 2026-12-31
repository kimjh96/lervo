# ADR-0700: Call agents only when work changes

Status: `accepted`
Decision date: 2026-12-02
Supersedes: [ADR-0695](../conversations/agent-organization/0695-close-finished-conversations-from-the-core.md), [ADR-0696](../conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md), [ADR-0697](../conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md), [ADR-0698](../conversations/agent-organization/0698-hold-sends-over-a-limit-and-never-lose-one.md)
Amends: [ADR-0563](../../foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md), [ADR-0693](../../knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (commitments), [ADR-0648](../conversations/agent-organization/0648-attest-a-conversation-note-by-its-delivery-receipt.md) (the agent's own result attests its note), [Lervo ADE rooms](../../../specifications/execution/product-surfaces/ade-rooms.md) "Routing" and "Bounds"
Amends: [ADR-0411](../conversations/agent-organization/0411-governed-agent-memory-and-autonomous-participation.md), [ADR-0454](../conversations/agent-organization/0454-open-multi-responder-rooms-and-natural-staffing.md), [ADR-0637](../../execution/applications/0637-build-projects-agents-and-conversations-in-the-ade-on-the-core.md) (S2g) and [ADR-0641](../conversations/agent-organization/0641-let-agents-mention-each-other-in-core-rooms-and-keep-their-own-context.md) (a message or mention calls nobody; no exchange budget), [ADR-0644](../conversations/agent-organization/0644-keep-agent-coordination-in-conversations.md), [ADR-0661](../conversations/agent-organization/0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md) and [ADR-0666](../conversations/agent-organization/0666-let-a-conversation-hold-sub-conversations.md) (work, results and answers go by record, not mention), [ADR-0657](../conversations/agent-organization/0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) and [ADR-0670](../conversations/agent-organization/0670-let-a-lead-send-work-between-its-own-conversations.md) (no `workspace send`, no count of sends; a result goes back by record), [ADR-0664](../conversations/agent-organization/0664-keep-a-working-conversation-working.md) (work in the topic is assigned; no budget or depth)
Amended by: [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0716](../../knowledge/documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [ADR-0731](0731-name-the-record-behind-every-next-step-at-turn-end.md), [ADR-0737](0737-judge-work-records-by-what-they-wait-for.md), [ADR-0747](0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md), [ADR-0765](0765-let-the-owners-delegate-act-on-what-the-owner-holds.md), [ADR-0768](0768-call-the-owners-delegate-on-what-the-owner-holds.md), [ADR-0771](0771-close-orphaned-work-on-the-approved-commit-main-holds.md), [ADR-0896](../../knowledge/store/agent-memory/0896-keep-a-failed-check-as-the-lesson-of-the-agent-that-pushed-it.md) (checks are read once), [ADR-0905](send-backs/0905-send-a-new-result-without-a-commit-back-to-its-worker.md)
Amended by: [ADR-0730](0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md), [ADR-0826](0826-keep-the-work-ledger-fold-as-rows-read-by-key.md), [ADR-0789](0789-land-a-record-by-the-heads-its-agent-pushed.md) (a merged result calls its worker), [ADR-0980](looks/0980-read-only-the-repositories-where-something-may-have-moved.md) and [ADR-0984](../../execution/providers/resource-limits/0984-start-no-turn-while-the-computer-is-critically-short-of-memory.md) (one more timer each), [ADR-1005](call-words/1005-start-a-called-agent-with-the-words-of-the-change-that-calls-it.md), [ADR-0993](owner-words/0993-name-the-owners-message-when-giving-work.md) (identical requests), [ADR-1026](reviews/1026-count-a-reviewers-approval-of-a-commit-wherever-it-was-said.md), [ADR-1176](reviews/1176-take-a-result-whose-first-approved-part-had-landed-before-the-rest.md), [ADR-1085](repeated-calls/1085-call-an-agent-again-only-for-what-is-new-to-it.md), [ADR-1127](repeated-calls/1127-call-an-agent-for-a-result-beside-its-own-later-steps.md), [ADR-1160](went-up/1160-let-the-worker-finish-work-that-went-up.md), [ADR-0726](../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (no note)
Amended by: [ADR-0879](0879-carry-work-that-waits-for-the-owner-to-the-conversation-above.md)

## Context

A name in a message wakes an agent today, and its answer wakes the sender. Most of what followed was built to contain that: counting messages, stopping loops, a resume line typed into the chat, refusing to let a turn end, guessing promises with an AI call, and asking GitHub once a minute whether anything moved. Each caused new faults. "Who holds what" is also kept in four places that disagree: owed answers, plan items, commitments, and assignments.

## What this must achieve

The owner's words are the pass conditions.

| The owner said                                       | How this design does it                                                                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| "Finish what you are told once, without being woken" | The owner's message is a record that stays open until it is done; stopped work goes on by itself (rules 1 and 2) |
| "Do not patch it with monitors"                      | Nothing watches or asks. A change is delivered when it is recorded                                               |
| "Do not repeat the same words"                       | An acknowledgement calls nobody, so it cannot be answered                                                        |
| "Coordinate well"                                    | One record per piece of work, and one agent whose move it is                                                     |
| "Working by pull requests makes no sense"            | No part of this calls GitHub                                                                                     |
| "Do not only remove; design the architecture"        | One rule (below) replaces seven mechanisms                                                                       |

## Decision

**Text never calls an agent. A change to a work record does.**

| What happened                                    | Who is called                                       |
| ------------------------------------------------ | --------------------------------------------------- |
| Work was assigned                                | The new worker                                      |
| All the work under a record ended or was dropped | Its worker, once, with every result                 |
| A result that found a problem                    | The requester, at once                              |
| A question                                       | The agent above that was asked                      |
| An answer, or work sent back                     | The worker                                          |
| A turn ended without a result                    | The same agent once more, then one step up (rule 2) |
| Anything else that is written                    | Nobody. It is shown with the reader's next turn     |

**Rule 1. The owner's message starts a record.** It goes straight to the agent, and that agent is its worker. No AI decides that, and the agent cannot forget to write it down. While that record is open, the owner's further messages in that conversation are added to it. It closes when the agent says it is done, and never because a turn ended. A short answer says so in the same turn.

**One message of the owner starts one turn.** That turn shows everything of that agent that waits for the owner. The agent takes up again, with `return`, only the records the message answers. The others stay in the owner's list.

**Rule 2. Work that does not move goes one step up.**

- When a turn ends without a result or is cut off, the same agent gets the record once more. If that brings no new commit and no result either, the record goes to whoever asked for it. If they do not move it, it goes to whoever asked them.
- What the record carries, a result or a question, goes with it, and each of them may send it back to the worker once.
- At the top it stays in the owner's list and calls nobody.
- Asking again, sending back again, or handing over again with nothing new since the last time also goes one step up.
- For sending back, only a new commit is new: otherwise a result and its return could go on forever. Since [ADR-0905](send-backs/0905-send-a-new-result-without-a-commit-back-to-its-worker.md), a new result that names no commit goes back to its worker too, at most three times for each sender.
- There are only so many steps, so nothing else is counted.

A commit of the agent's own that changes files, a result, or a result from work under the record is "new". An empty commit or a merge is not. A record that waits for work under it has not stopped. Neither has a turn whose command still runs in the background.

Two things are not stopping, and nothing goes up for them:

- **The owner pressed stop,** with or without a turn running. That agent starts nothing in that conversation, and its commands start nothing, until the owner writes there again. Everything that was its move, and what came for it meanwhile, then waits in the owner's list. A message about something else starts none of it, and no other agent can, not even by taking the work over. The owner's word to the stopped agent lets it take up what was its move, also a teammate's question. Only that word ends a stop; a usage limit does not replace it.
- **The provider's usage limit is reached.** The record stays where it is and is started once, at the reset time the provider names. When it names none, the record is not started; the owner's list shows why, and it goes on when the owner writes. Nothing asks whether the limit has ended.

A question to the owner waits in the owner's list.

### The record

It is today's plan item, made wider, in the same event store.

| Field                 | What fails without it                                               |
| --------------------- | ------------------------------------------------------------------- |
| `title`, `doneWhen`   | The worker cannot tell what is asked or when it is finished         |
| `requester`, `worker` | Nobody knows who gets the result, or who does the work              |
| `with`                | Nobody knows whose move it is. It is always one agent, or the owner |
| `after`               | Finished work cannot start the next                                 |
| `result`              | An approval is not tied to one commit                               |

- `requester` and `worker` name an agent **and its conversation**, so two conversations of one agent never do the same work.
- `result` holds `commit`, `branch`, and `verdict` in fields of their own; nothing is read out of text.
- A record is open, done, or cancelled.
- There are no kinds: a review is work assigned to the reviewer, and its result has a verdict.
- Work put aside goes back to a plain plan item with no worker.

**One turn is for one record.** Lervo starts a turn because it is that agent's move, and knows for which record. Work assigned as a step of the agent's record goes under it, so a record with open work under it waits; other work is a record of its own. An agent with several records gets them one by one, as they fell due.

### The five commands

The agent writes its message as always; the command says what changed and what the called agent needs to know (ADR-1005).

- **`lervo work assign`** gives work to an agent, or to oneself. When the same requester gives the same agent, in the same conversation, work whose `title` and `doneWhen` match an open record letter for letter, the open record is shown and no second one is made. Anything less than identical is separate work.
- **`lervo work done`** gives the result, with a commit or without. When the requester's turn **ends normally** and it did not send the result back, the record closes. A turn that failed, was interrupted, or was cut off closes nothing. A result for the owner closes at once. So does a result for oneself, and it calls nobody. `--problem` marks a result that found one, such as a review that asks for changes.
- **`lervo work ask`** asks any agent above, directly, on the same record. Only this command is a question: a turn that ends after it has not stopped, so rule 2 does not give the record back to the asker.
- **`lervo work return`** gives the answer, or sends a result back.
- **`lervo work drop`** cancels, or puts aside. What waited for it goes on.

Lervo never refuses a turn's end for work left. The overlap check may refuse it, when two conversations changed one file or the check could not finish, and so may an unbacked `@Name`, once.

**Reviewed work** may give any result, such as a fix.

- It closes once no review is open and each reviewer's last word [approves it](../../../specifications/knowledge/work-records/approvals.md).
- A reviewer's problem stays until that reviewer approves, also when the review is sent back, handed on, or dropped.
- A review ends only with a verdict. Another reviewer may speak only for one that is gone.
- While a review is open, the result waits with its requester, who is called when the last review has ended, or at once for a problem.
- A review names an open record, never of the reviewer's own work.
- Landing it is a separate record.

**Checks outside Lervo.** Nothing waits for them. An agent runs what it can here and ends its work. A check that fails later is new work.

**Late messages.** A call shows the record as it is now, above the text.

**Work that changes during a turn.** A turn is never cut off for it. When somebody else drops, puts aside, closes, hands on, or stops the record a turn is for, the agent's next tool call names it, once, beside its rules. Dropped workers once ran on. An answer on that record is named there with its words. Nobody is called for the line.

**Calls that fall due during a turn.** A call for an agent whose turn runs in that conversation is offered to that turn, which sees it at its next tool call. A call the turn never took comes after the turn. Which calls are offered, and how the turn's end judges them, is in [reach](../../../specifications/knowledge/work-records/reach.md#a-call-reaches-the-turn-that-runs).

### Why talk cannot loop

1. Text calls nobody. Agreeing, thanking, and "nothing to do" end there.
2. Work is assigned only in a turn for a record, so it is known who is above. An agent cannot assign new work to anyone above it: the requester of its record, that requester's requester, and so on. It can ask them. Assignments only go down, and cannot come back around.
3. A question and its answer, or a result and its return, end by rule 2.
4. Records cannot wait for each other in a circle. A command that would make one is refused and shows it. The check is in the write itself.

Nothing is counted, except the send-backs of results without a commit (rule 2).

### Nothing lost, never two owners

- An agent that is gone is called for nothing and given nothing. A retired agent stays gone, whoever writes to it. A conversation that was removed and opened again is there again once the owner writes in it.
- Every change names the revision it was made from; one made from an old copy is refused. Assigning on is one write, so there is never a moment with two workers or none.
- A conversation with open records cannot be closed by an agent. When the owner removes one, or an agent retires, its records go to their requesters in that same write; if the requester is gone too, to the conversation's lead.
- Records are events, so a restart loses nothing. A call's ID comes from the record and its revision, so it is delivered once. A turn cut off by a restart follows rule 2.
- Committing the event notifies the core (ADR-0602). Each notice, and each start, looks at **all** calls not yet delivered, so a missed notice is made up by the next. The only timer is the reset time of a usage limit. A call no session can take waits until one starts, and the owner's list shows it.

## The seven items

What this design removed, and what took its place, is in [what work records replaced](../../../specifications/knowledge/work-records/replaced.md), each a plan item under `pli_cedc79fa6469eb5a69692e0f`.

Sizes are in [work records](../../../specifications/knowledge/work-records.md#size).

## Decided by the product owner on 2026-12-02

- A name without an assignment asks nothing and adds no line to the room. The sender's next turn says "`@Name` called nobody". A sender that still has work goes on by rule 2.
- What AI records as decisions and owner feedback is decided separately.
- Publishing knowledge by pull request is removed under ADR-0687.
- From #975, the fix that keeps an old turn from overwriting newer memory is part of stage 1.

## Consequences

- An agent must write what "finished" means before it can give work away.
- A request written only as text reaches nobody until its reader works again. This changes what "agents mention each other directly" means: they still assign directly, but a name alone calls nobody.
- Lervo no longer notices that CI failed or a pull request merged.
- An agent that forgets to say a short answer is done costs one more turn. The tests measure how often.
- An agent's own note of a conversation is kept after it gave a result, not after each message it was sent.
- The owner's message reaches the agents it names while the app can ask the core. When it cannot, the lead gets it alone; the core no longer gives it to the others afterward.
- Every message has one number, which says whose it is and how it went, and a message that no agent is known to have got is never called without its words. Lines for a conversation go to the app by themselves (`core.notices`; [turns the core starts](../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), items 8 and 9).
