# ADR-1085: Call an agent again only for what is new to it

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0700](../0700-call-agents-only-when-work-changes.md) (rule 1: a message that joined a turn for other work; the call when what a record waited for ends)
Amends: [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (a handed wait also stands when its worker takes a result it was called for, and when a usage limit ends the turn that handed it)
Related: [waits](../../../../specifications/knowledge/work-records/waits.md), `pli_341eed08`, `pli_1278f257`

## Context

Bora read 75 of the 164 turns that began with "Lervo gives you this work again" on 2026-12-28 between 00:00Z and 12:40Z. 20 of them moved nothing on: 17 of 43 in this repository and 3 of 32 in a second project. All 164 turns cost 322.6 million input-token equivalents. Three of the causes are decisions in the ledger's code:

- **A result taken.** When work ends with a result, the record that waits for it is called. When its requester later took the result, the same code called the record a second time. That change also gave the record a new revision, so the wait its worker had handed Lervo no longer answered the call. On 2026-12-28 Noel took one result and five records that waited for the next evening were called within minutes.
- **A usage limit.** A turn that a limit ended gave its record again at the reset, whatever the turn had done. `pli_e0571b` handed a program to Lervo at 05:28:41Z, the limit came at 05:29:51Z, and the record was called while the program still ran.
- **The owner's message, answered.** A message that joins a turn for other work calls its record after that turn. The agent reads it in the turn, and usually answers it there. It was then given the same words again.

The store holds how often each happened from 2026-12-20 to 2026-12-28, in this repository and the second project:

| Cause                                                       | This repository | Second project |
| ----------------------------------------------------------- | --------------- | -------------- |
| Calls after a worker took a result while its own wait stood | 76              | 4              |
| Calls after a limit while a wait of that turn stood         | 2               | 2              |
| Calls that gave messages again that had joined a turn       | 8               | 37             |

The last row is an upper bound: the store does not say which of those messages the turn had answered.

## Decision

1. **Taking a result tells its taker nothing.** `callWaiting` is told what an end is to those who wait: `ended`, `problem`, or `taken`. When a worker itself takes a result that was given before, and its record has a handed wait of any kind that still holds, nothing is written for that record. The wait's end calls it. A result that somebody else takes, and work that ends for the first time, call as before.
2. **A limit leaves a handed wait standing.** When the turn that met the limit had handed its record a wait after the call it was for, the record is not called at the reset. It is called as before when the wait is older than the call, when results under it are still to be taken, and when the record is the owner's or urgent, because the owner may not have an answer yet.
3. **A message the turn answered is taken as told in it.** At a turn's end the core already reads the session's transcript for the owner's messages. It now also looks for the turn's last words after the message. Found there, and when the turn ended normally, the message's call is recorded as made and rule 2 judges its record, as after a turn that the message began. Otherwise the message is given after the turn, as before. So is every message of a record that has another one still to be told: a record's calls are kept as one revision, which cannot say that one message was told and another was not, and judging the record would put out the urgency of the one nobody read.

The order of the transcript's lines decides, never their times. A provider can write a message that joined a turn under the time it came, before the words it stands behind. A message that the next turn began with stands after the last words, so the turn that ended did not answer it.

A pause inside a turn ([ADR-1076](../../../execution/providers/resource-limits/1076-start-a-running-sessions-provider-again-when-its-settings-are-outdated.md)) settles what the agent has read, so that the restart loses nothing, and does not say it was answered. The core keeps those messages until the turn that goes on ends, and then looks for its last words after them.

### What still wakes

Each rule rests a record only where something else is certain to call it: the end of the handed wait (1 and 2), or rule 2's own judgment (3). A record with no wait and nothing under it is still given once more.

### Limits

- "Answered" means that the turn read the message and said its last words after it. Whether those words answer the owner is not judged here.
- A turn that hands a wait, goes on working, and then meets a limit rests until the wait ends. The command that hands a wait asks the agent to end its turn.
- Without a transcript Lervo can read, or when the last words are not in it yet, the message is given again.
- A message that joined a turn which a limit or a failure ended is not called apart once the owner's next message opened a turn. Its agent has read it by then: with Claude Code 2.1.358 against a local stub on 2027-01-01, the request that answered the next message held it in 8 of 8 runs, over a limit and a failure, each with the message between two tool calls and during the last request (`pli_99f6bebe`). Other providers were not tried.
- Waking again after a failed connection, and rule 2's own second call, were other causes in Bora's reading. They are not changed here.

## Rejected alternatives

- **Compare the record before and after, and call only when it became ready.** A result can also be taken by Lervo when its commit lands. That is news to a worker that rests for the landing, and nothing else would call it.
- **Take every message that joined a turn as told.** One that arrives after the agent's last request is not read in that turn, and the owner would wait for an answer that never comes.
- **Keep the wait's revision in step with the record's.** The wait would then also stand against changes its worker does not know of.

## Verification

- `packages/repository-knowledge/test/work-record-call-again.test.ts` has each scene that rests beside the scenes that must still wake. `apps/cli/test/work-arrivals.test.ts` and `apps/cli/test/work-room-held-ends.test.ts` hold the reading of the transcript and the way to the turn's end.
- 17 defects were planted one at a time, among them each of the three old behaviors. The tests caught 17. The review then found two ways to lose a message that the turn had not answered; each has a scene that failed before it was closed, and 4 more planted defects around them were caught.
- Orin's 6,000 random orders of messages, turns, limits, and waits left 36 messages untold on the code before this decision and 36 with it. Without the rule about another message still to be told, it was 54.
- On an installed day, count the same three causes with the same script, and the turns that began with "Lervo gives you this work again" that moved nothing on. A record that rests past the end of its wait means the decision is wrong and is reverted.
