# ADR-0700: Keep one record for one piece of work

Status: `proposed`
Decision date: 2026-12-02
Replaces, once accepted: [ADR-0696](../conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md)
Amends, once accepted: [ADR-0697](../conversations/agent-organization/0697-hold-over-the-exchange-budget-and-stop-loops-by-evidence.md) (how a loop is judged and resumed), [ADR-0563](../../foundation/0563-keep-the-plan-in-a-ledger-lervo-owns-and-check-it-at-every-stop.md) (what a plan item holds), ADR-0693 (a commitment is no longer a memory entry)

## Context

"Who holds what" is kept in four places today:

| Place                      | What it holds              | What goes wrong                                                                                     |
| -------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------- |
| Owed answers (routing)     | Who must answer whom       | Given up after 24 hours, or past 512 entries, without a word                                        |
| Plan items                 | Titles and state           | No holder: on 2026-12-02 Lervo's own ledger had 606 open items and 31 in progress, none with a name |
| Commitments (agent memory) | Promises                   | Waiting and closing lean on GitHub; a hand-over is two writes, so two agents can hold one           |
| Assignments (path leases)  | Which files an agent edits | Also read as "who does this work"                                                                   |

Because the places disagree, Lervo asked GitHub what happened: once a minute while a commitment waited on a pull request, and again to decide whether agents were making progress. A repository without GitHub loses those features, and a wait on a pull request there never ends. Work without a commit, such as a review or an answer, cannot be finished at all.

The owner asked for a proper design, not only for GitHub's removal.

## Decision

One piece of work has one **record** in Lervo. The record is today's plan item, made wider. There is no new store: records are events in the project's event store, beside the plan events that exist now.

### What a record holds

| Field         | Meaning                                                                   |
| ------------- | ------------------------------------------------------------------------- |
| `itemId`      | The plan item ID that exists today (`pli_…`)                              |
| `title`       | One line                                                                  |
| `doneWhen`    | One line: when it is finished                                             |
| `requester`   | The agent that asked, or the owner                                        |
| `holder`      | The one agent that must move it, or none while nobody has it              |
| `state`       | One of the states below                                                   |
| `after`       | Records that must finish first                                            |
| `reviews`     | Who reviews, which commit each approved or sent back                      |
| `workspaceId` | The conversation it belongs to                                            |
| `revision`    | How many events changed it; used to refuse a change made from an old copy |

A record holds no message text. It can hold a digest that finds the message in its transcript.

A record that can have a holder is one of four kinds:

- **work**: something to do. `directive`, `plan` and `finding` items become work when they get a holder.
- **review**: a child of a work record. Its holder is the reviewer.
- **request**: a mention that has not been answered. It replaces the owed answer. Its event is the `room.mention.recorded` that exists already, so a question adds no event; its answer adds one.
- **decision**: something only the owner can decide. Its holder is the owner, and it shows where the owner's other items show.

### Exactly one next actor

Every open record that has a holder is in one state, and each state names exactly one party that must act next:

| State         | Who acts next                                       |
| ------------- | --------------------------------------------------- |
| `queued`      | The holder, after the work it has started           |
| `in_progress` | The holder                                          |
| `in_review`   | The reviewers, through their review records         |
| `blocked`     | The holders of the records in `after`               |
| `reported`    | The requester: accept the result, or send it back   |
| `parked`      | The requester: the work was put aside on purpose    |
| `stalled`     | The requester: the holder stopped without finishing |

Two rules follow, and a test checks both over random sequences of commands:

1. **No work disappears.** From any open record with a holder, following "who acts next" always ends at an agent, the owner, or a parked record. It never ends at nothing and never runs in a circle. Nothing waits for parked work (see "Continuing").
2. **No work has two owners.** One event sets the holder. It names the revision it was decided from; a change made from an older revision is refused with `plan_item_changed`. A hand-over is that single event, so there is no moment with two holders or none.

### 1. Assigning

`lervo plan assign` makes the record and gives it to the holder as its next turn, in one step. The same command gives an existing item a holder.

Four ways a record gets a holder:

- **An assignment**, by the command above.
- **Taking it**: an agent takes an open item itself (`lervo plan take`).
- **The owner's turn**: the assessment that already turns the owner's instructions into items now sets the agent the owner addressed as holder.
- **A promise in a reply**: the capture that already writes "I will do X" as a commitment writes a record held by that agent. This covers an agent that only answers "started". Neither of the last two adds a model call.

The holder ends its duty in one of four ways, and no other: **finish** it, **hand** it to a teammate, **block** it, or **send it for review**. The `Stop` gate reads the records at each turn's end. A turn that leaves the agent's started record in none of these is refused, at most three times, as today. The fourth time the record becomes `stalled` and its requester gets one turn saying so. A requester that also stops without deciding puts it on the owner's list.

The gate looks at `in_progress` records, review records, reports to accept, and unanswered requests. It does not look at `queued` ones, so a backlog never keeps a turn from ending.

**Blocking names what it waits for**, always as a record:

- other records (`--on`), which is the normal case;
- the owner (`--owner "<question>"`), which makes a decision record;
- a teammate's answer, which is that request record.

A reason that is not a record, such as "waiting for CI", is refused. Something outside Lervo is either work somebody holds ("read the CI result and land it") or a question to the owner. An agent that needs an outside result reads it in its own turn. Lervo never watches it.

**Requests settle themselves.** The turn that asks nobody answers every request its agent holds, as the router decides today. A turn that asks another agent first leaves the request `blocked` on the new one. When that link would close a circle, it is left off and the request stays with its holder, because a mention cannot be refused.

### 2. Continuing

A record becomes ready when the last record in its `after` closes, when its review returns, when its result is sent back, or when its holder finishes the work before it in the queue. The holder gets its turn then.

- **No asking on a timer.** Committing an event already notifies the core-link resident through the change channel (ADR-0602). It reads the new events and delivers. No timer and no outside service.
- **Order.** An agent has one started record per conversation. The next one starts when it finishes, blocks, or hands over the current one: first what others wait for, then the oldest.
- **Once each.** A delivery's ID comes from the record and its revision. `plan.item.delivered` is recorded after the session took it. A delivery repeated after a crash carries the same ID and is dropped.
- **No session can take it.** The turn is tried again when a session of that agent starts or the session host connects, and the owner's list shows it until then. A retired holder's records become `stalled`, and a retired requester's go to the conversation's lead, in the same transaction as the retirement.

**Parked or cancelled work that others wait for.** The holders waiting for it get a turn at once and choose again. They never wait for something that was put aside.

**Agents that wait on each other.** Every wait is a link between records, so a circle is visible before it exists. A command that would close a circle is refused with `plan_item_cycle` and names the records in it. Review records and requests are links too. The check runs in the transaction that writes the link, so two agents cannot each write half of a circle.

### 3. Review

`lervo plan review <item> --to <agent> --commit <sha>` makes a review record and puts the work `in_review`. The reviewer answers with `approve` or `return`, for that commit. What it found stays a normal message in the room; nothing is read out of prose or out of a pull request.

Approval is for one commit, the reviewer is never the holder, and work that landed differently from what was approved does not count as reviewed. The exact rules are in [work records](../../../specifications/knowledge/work-records.md#review-rules).

### 4. Finishing

| Result                                   | What closes it                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A commit, a tag, or a file               | Lervo checks it in the local checkout. A commit must be on the branch named in `doneWhen` or the base |
| Another record, or an event Lervo holds  | It is `done`, or it exists and is not a record event                                                  |
| A review                                 | The verdict                                                                                           |
| An answer to a request                   | The turn that answers, as the router decides today                                                    |
| Anything else: research, advice, a check | `lervo plan report` makes it `reported`; the requester runs `accept` or `return`                      |

Accepting is not a message: the requester's own gate shows the report, and one command closes it. The owner is never asked to accept; a record the owner asked for closes on the report itself, with the turn that reported it. An agent that asked itself for the work needs a commit, a file, a tag, or another agent's review.

Pull requests are no longer evidence. Old entries that name one keep the name as text, shown as "not checked".

### 5. Judging a loop

A loop is talk that moves no record. Commands run, files read, and posts on a pull request never count, for or against.

- **A chain** is turns that caused one another: A's message started B's turn, whose message started C's. Four teammates answering one question are four chains of two, not a chain of eight.
- **A record advances** when a new commit by its holder is recorded on it, a review verdict is given for a commit that reviewer had not judged, a result is accepted, or it closes as done. Lervo records the holder's new commits itself, from the worktree's reflog, when the turn ends and before its messages go out.
- **What does not advance a record**: making one, retitling it, handing it over, blocking or unblocking it, sending a result back, and answering a request. Two agents can repeat these forever.
- **The limit**: a chain of 6 turns in which no record held or requested by its agents advanced. The replay below can change the number before this decision is accepted; it cannot change what counts.
- **A long chain** that keeps advancing records is never stopped for its length. The depth limit of 24 goes away. The sliding window of ADR-0697 stays, and so does holding instead of dropping.
- **Resuming** changes a record: the decider assigns, hands over, parks, or cancels one of the records the loop is about. Saying "continue" alone resumes nothing. The owner's turn still resumes every loop. Who decides is unchanged from ADR-0697.
- **Wakes.** A turn Lervo starts because a record advanced begins a new chain. Every other turn Lervo starts (sent back, handed over, stalled, put aside) continues the chain it came from, so it cannot reset the count.

### 6. Restart

Records are events, so a restart loses nothing. Lists are read through one rebuildable projection, advanced from its last event, because reading every mention at every turn would be slow. A projection that does not match the store is rebuilt, and until then the gate says it could not check.

At start the resident compares ready records with `plan.item.delivered` and delivers what is missing.

### 7. What GitHub is for

GitHub is where code is pushed. Nothing in this decision calls it, and a test fails if something does. What goes away, and the two uses that stay outside this flow, are listed in [work records](../../../specifications/knowledge/work-records.md#what-github-is-for).

## Moving the old records

One transaction moves every open commitment and owed answer, and records decide only once it is complete, so at every moment exactly one side decides. Nothing old is deleted. Moved work starts parked, and each conversation's lead gets one turn to choose what starts. The table, the events, the failure meanings, and the tests are in [work records](../../../specifications/knowledge/work-records.md).

## Stages

| Stage | Contents                                                                                                                                                                                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Records, assign, take, hand, block, park, review, report, accept, the gate, continuing, the loop rule, moving old records, and the removals above. CLI release 2 ships with this stage and not before |
| 2     | Path claims name the record they are for, so files and work show together; the workstream lists records in place of its own next actions                                                              |
| 3     | The ADE shows records: what each agent holds, what it waits for, what the owner must decide                                                                                                           |

## Rejected

- **Keeping the four places and syncing them.** Two copies that can disagree are what failed.
- **A mention as the assignment.** Lervo cannot tell a question from a task by its words, and guessing would make records nobody agreed to. The promise in the reply is read by the capture that exists, with its independent check.
- **A wait with a time on it** ("look again at 15:00"). It is asking on a timer under another name.
- **Counting commands or files read as progress.** A loop can read files forever. Today's records show both a loop that did and honest reviews that did; a review now advances a record through its verdict.

## Consequences

- An agent learns "finish, hand, block, or send for review" in place of five commitment commands.
- Lervo stops noticing by itself that CI finished or that a pull request merged. Whoever holds the landing looks, in its own turn.
- A chain of more than 6 turns that only discusses, with no record advancing, stops for a decision, even when the discussion is useful. The cost is one turn of the decider, who turns it into a record. Nothing sent is lost.
- The ledger grows by about one event per answered mention, near 1,300 a day at the rate of 2026-12-02. The projection keeps reading fast.
