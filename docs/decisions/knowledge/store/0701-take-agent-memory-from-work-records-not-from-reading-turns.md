# ADR-0701: Take agent memory from work records, not from reading turns

Status: `proposed`
Decision date: 2026-12-03
Amends: [ADR-0693](0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (decision 2, capture in the turn), once accepted
Related: [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [ADR-0696](../../coordination/conversations/agent-organization/0696-let-agents-finish-what-they-take-without-being-woken.md), [ADR-0700](../../coordination/work-records/0700-call-agents-only-when-work-changes.md), [work records](../../../specifications/execution/operating-attention/work-records.md), [agent memory entries](../../../specifications/knowledge/knowledge-store/agent-memory-entries.md)

## Context

ADR-0693 has an AI read every agent turn after its `Stop`: one call proposes entries, and a second call cross-checks them. While agents work, ADR-0675 admits at most four background calls an hour on a host, shared by every knowledge stage. On 2026-12-03 the capture queue in lervo stayed full, so we measured how fast turns are made and how fast they are read.

### Measurement

We copied the event stores of lervo, axli, and argo to a private directory, counted events from 2026-12-02T15:00Z (midnight in Korea) to 2026-12-03T04:15Z, and then deleted the copies. Turns are `terminal.turn.observed` events. Capture calls are `resource.usage.recorded` events whose run starts with `run_memcapture` (capture) or `run_memcheck` (cross-check). The turn count includes any turns in the owner's own terminal, so the number of agent turns is at most this figure.

| UTC hour (lervo) | Turns | Capture calls | Cross-check calls |
| ---------------- | ----: | ------------: | ----------------: |
| 2026-12-02 15:00 |    88 |             3 |                 0 |
| 2026-12-02 16:00 |   118 |             2 |                 0 |
| 2026-12-02 17:00 |    41 |             3 |                 0 |
| 2026-12-02 18:00 |     1 |             1 |                 0 |
| 2026-12-02 19:00 |    43 |             0 |                 0 |
| 2026-12-03 01:00 |     8 |             0 |                 0 |
| 2026-12-03 02:00 |    17 |             2 |                 0 |
| 2026-12-03 03:00 |    73 |             0 |                 0 |
| 2026-12-03 04:00 |    16 |             0 |                 0 |
| **Total**        |   405 |            11 |                 0 |

- **lervo.** Agents made up to 118 turns an hour. Capture read 11 turns. No cross-check call has ever run on this host, and an entry is written only after one passes, so capture has written no entry. At 04:15Z the queue held 65 turns, all ended after 03:27Z: 64 waiting and 1 held after a provider deferral. The installed queue keeps at most 64 turns, so the rest of the day's turns were dropped unread. All background calls in the window numbered 40: 11 memory capture, 18 owner-rule capture, 7 freshness, and 4 knowledge.
- **axli and argo.** No turns in the window. The last turns were at 2026-12-01T07:46Z and 2026-11-28T12:55Z. Neither has ever made a capture call, and both queues are empty.

The records do not say whether each capture call proposed nothing or its cross-check was refused by the share; either way, nothing was written. Reading a turn takes up to two calls, and the share admits four an hour for every stage. Batching ([#991](https://github.com/kimjh96/lervo/pull/991)) keeps proposals between calls, reads up to 16 turns per call, and stops dropping turns. Even if memory had the whole share, that comes to about 32 turns an hour, against 118 at the peak, and the other stages would stop.

In the same window, lervo's work records already held what memory is for:

- 34 work results sent with `lervo work done`, 20 of them with a commit;
- 33 works closed, 17 of them with a commit;
- 2 `problem` verdicts;
- 2 questions asked and 2 answered;
- 76 plan items closed, 15 of them with commit evidence.

These records say what was done, on which work, and with which evidence, and they cost no AI call. Lervo checks only that the evidence exists, such as a commit. A work's title and finished-when condition are the words of the agent that assigned it, and a close reason is the words of the agent that closed the item.

They do not hold everything a memory entry would need. Every `plan.item.closed` event names the `system` as its actor, so it does not say which agent closed the item. An `answered` work record holds no answer text, and a verdict holds only the message's digest; the text stays in the conversation. Of 13 review approvals, 7 were sent with `--approve --commit`, naming the commit under review, not one the reviewer made.

## Decision

1. **AI reads only the owner's messages.** No AI call reads an agent's turn for memory. The `Stop` hook stops queueing agent turns, and the agent memory capture and cross-check stages are removed. Owner-turn capture ([ADR-0467](../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md)) remains the only AI read of conversation turns, and it reads only the owner's messages, as it does today.
2. **Results come from work records.** Lervo writes a `result` entry with no AI call when:
   - work is sent back with `lervo work done --commit` and no verdict: the entry goes to the worker, its subject is the work's plan item, and its text is built from the work's title and finished-when condition. A result with a verdict is a review, so it writes no `result` (decision 4);
   - a plan item closes with commit, release, or event evidence and names who closed it (decision 3): the entry goes to that agent, and its text is built from the item's title and close reason. A `plan.item.closed` that a work record's change writes, such as accepting a result or dropping a work ([work records](../../../specifications/execution/operating-attention/work-records.md)), writes no entry: the work's `done` already wrote the result, and the agent that accepts it did not do the work;
   - a merge or a release that ADR-0693 already observes directly lands.

   The evidence is the record's commit, branch, release, or event, and the evidence check of ADR-0693 runs as before. An entry's text comes only from the record's fields, never from the turn's prose. Work sent back without evidence writes nothing, because a result needs verified evidence.

3. **Decisions come from records of a choice.** Lervo writes a `decision` entry with no AI call when a plan item is cancelled or superseded with a reason given by `--reason`: the entry goes to the agent that closed it, and its text is built from the item's title and the reason. A work dropped with `lervo work drop` carries Lervo's fixed reason, not a choice, and like every close a work record's change writes (decision 2), it writes nothing.

   To name that agent, `plan.item.closed` gains one field:
   - `closedBy`: `{ kind: "agent", agentId, workspaceId }`, the session's agent as `lervo work` resolves it, or `null` when the command runs outside an agent's session or the agent cannot be resolved.
   - Privacy: identifiers only, no text, the same as the work record's parties.
   - Failure: `null` means no one is known, so the close writes no entry. Events written before the field have no closer and write none.

   An answered `lervo work ask` writes nothing: the record does not hold the answer, and keeping the answer's text in the record would bring turn prose into it. An agent that took a decision from an answer records it with `lervo agent memory record`.

   The owner's decisions stay owner rules, captured from the owner's messages. Owner feedback that intake classifies as about one agent's work becomes that agent's `feedback` entry, as ADR-0693 decides.

4. **Feedback comes from verdicts.** A `problem` verdict on reviewed work writes a `feedback` entry for the worker. Its text is built from fields only: the reviewer, the commit reviewed, and the work's title, saying that the reviewer found a problem. Its anchors are the commit and the verdict message's digest, so the worker finds the message in the conversation. The message text is not copied. An approval writes nothing for either agent, with or without `--commit`.
5. **What no record shows, the agent records itself.** `lervo agent memory record` stays as ADR-0693 defines it, evidence-checked. It remains the only way an agent's own words become an entry.
6. **Everything else in ADR-0693 stays**, including entries merged by subject, the evidence check, delivery, anchors, recall, the lifecycle, and team levels. An entry still never carries a commitment, as decided on 2026-12-02. The cross-check of decision 2 is dropped, because every entry's text now comes only from record fields or from the agent's own `record` command, and no AI wrote it.
7. **Turns already queued are not read.** The release that stops queueing moves each host's queue to a dated directory beside it, instead of deleting it. The queue holds only transcript pointers, so nothing in it is lost that the transcript does not keep. The moved directory is deleted 30 days after the move, which the upgrade report names after the fact.

## Consequences

- Agent memory makes no background AI call. The ADR-0675 share goes to owner-rule capture and document freshness, which compete for it today.
- Memory is written when the work record changes, within the same command, not when the queue catches up.
- These leave no memory unless the agent records it, and this is the cost:
  - a turn that decides something with no work record behind it;
  - work sent back without a commit (6 of the 19 results that were not reviews on 2026-12-03);
  - a decision taken from an answer to `lervo work ask`;
  - the content of a `problem` verdict, which stays in the conversation.

  Verification measures the cost against what the queue would have read.

- An entry's text is shorter and more structured: a work's title and condition, not a summary of the turn.
- Batching in #991 is no longer needed. Its notice for a capture that stays behind is no longer needed either, because the queue goes away.
- `pli_e5efca52` (putting back copied turns) is closed as moot: no AI reads turns, so there is nothing to put back.

## Verification

- An agent turn's `Stop` queues nothing, and no `run_memcapture` or `run_memcheck` call is made over a day of team work.
- `lervo work done --commit` writes one `result` entry for the worker, merged by the work's subject, and a second `done` on the same work makes a new version, not a second entry.
- A `result` whose commit Lervo cannot find is refused with its reason, as before.
- A plan item cancelled with `--reason` in an agent's session writes a `decision` for that agent, and `plan.item.closed` names it in `closedBy`. A close outside an agent's session has `closedBy: null` and writes nothing. A work drop writes nothing. An answered `lervo work ask` writes nothing.
- A `problem` verdict writes a `feedback` entry for the worker with no message text, anchored to the commit and the message digest. An approval writes nothing, and `--approve --commit` writes no `result` for the reviewer.
- A work closed because its requester accepted the result writes no `result` for the requester, and only the worker's `done` wrote one.
- No entry's text contains words from the turn that are absent from the work record.
- Over the first week, entries per working day are counted against the turns the old queue would have read, and the result is recorded in the agent memory spec.

## Rollout

1. This ADR, reviewed by Bora.
2. `closedBy` on `plan.item.closed`, with its event contract, and record-sourced `result`, `decision`, and `feedback` entries, written from the work and plan commands.
3. The `Stop` hook stops queueing agent turns. The capture stages are removed, and each host's queue is moved aside on upgrade.
4. The agent memory spec and the operating-attention contract drop the queue and its notice.
