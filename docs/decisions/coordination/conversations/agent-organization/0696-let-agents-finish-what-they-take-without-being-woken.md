# ADR-0696: Let agents finish what they take without being woken

Status: `proposed` (part 2 is amended by [ADR-0699](0699-wake-agents-from-lervo-not-from-github.md): the owner rejected waking agents from GitHub on 2026-12-02)
Decision date: 2026-12-01
Amends: [ADR-0693](../../../knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (a commitment names what it waits on)
Applies: [Turns that waited, and anchors that moved](../../../../specifications/execution/product-surfaces/ade-rooms/turns-that-waited.md) (the anchor check and the batch turn)

## Context

On 2026-12-01 agents ended turns with work they had taken and could still do:

- "I'll merge once CI passes."
- "Waiting for Orin."
- "Next I'll start C2."

Nothing woke them when that time came. The owner or the product owner had to prod each one, and each prod cost a turn.

The same day showed two more failures:

- Work reached a second session of the same agent. A request about PR 865 reached Noel's session in PR 867's conversation, which pushed to a branch Noel's first session owned.
- A release reached two Sena sessions: one tagged `v0.78.0`, and the other, a minute later, planned to skip it.

Each failure needed a person to notice. The owner approved a structural fix with three parts, without periodic polling or a scheduled monitor. One part, learning that CI finished, cannot be done without asking the forge; part 2 states the bounded polling that needs, and who decided it.

## Decision

### 1. A turn does not end while its agent holds work it can do now (Stop gate)

- **The source is ADR-0693.** An agent's open `commitment` entries are its work. Each commitment names what closes it (a merge, a plan item, an answer in a conversation), and it can also name what it waits on: an event from part 2, with its anchor.
- **Actionable means not waiting.** A commitment is actionable when it waits on nothing, or when the event it waits on has already happened.
- **The gate.** The existing `Stop` hook refuses to end the turn while the agent holds an actionable commitment. The refusal names each one, and the agent continues.
- **Not valid end states:** acknowledging a commitment, saying it will be done later, or restating it. To end the turn, the agent finishes the commitment, records what it waits on, or hands it over.
- **Recorded in the turn.** The agent records each of these with a command that writes to the store at once, so the gate sees it before the turn's capture runs. `<item>` is the commitment's ADR-0693 item ID or its subject, which names one item of the calling agent:
  - `lervo agent commitment add --subject <s> --closes-on <anchor>` takes on new work;
  - `lervo agent commitment done <item> --evidence <ref>` closes one with its evidence;
  - `lervo agent commitment wait <item> --on <event> --anchor <anchor>` says what it waits on, or `--on room_answered --from <agent>` for an answer in the current conversation;
  - `lervo agent commitment hand <item> --to <agent>` hands it to another agent, which then holds it. An item is one agent's entry on one subject (ADR-0693), so the command records a new commitment for the receiver and a `decision` version of the giver's item naming the receiver, which ends the giver's commitment. The receiver's commitment keeps the giver's `closesOn` and `waitsOn`, `since` included, so a hand-off neither restarts nor drops a wait. The giver's `decision` keeps the commitment's anchors, so ADR-0693 decision 8 treats it as tied to one event, and repeated hand-offs never rise as a lesson. Its text is exactly `Handed to <agent ID>.`, and both writes carry one `recordedAt`, the hand-off time. A repeated `hand` after a failed second write leaves the receiver's commitment as it is and writes the giver's `decision` with the receiver's `recordedAt`. When the receiver already holds a different commitment on the same subject, `hand` is refused with `commitment_subject_taken` and writes nothing, because a version on that item would overwrite the receiver's own work.
  - `lervo agent commitment withdraw <item>` closes one Lervo captured by mistake (below).
- **Checked before refusing.** Before it refuses, the gate runs the anchor check on each commitment's closing condition. A commitment whose condition already holds, such as a merge that has landed, closes as a `result` (ADR-0693) instead of blocking the turn.
- **Bound.** The gate refuses at most 3 times in one turn. On the fourth `Stop` the turn ends. The agent's conversation lead and the product owner then see an `agent.commitment.unfinished` line naming the commitment. That is a backstop, never a silent pass.
- **Unchecked waits at the turn's end.** When the gate lets a turn end while a commitment's wait could not be checked, its message names each such wait and the reason, every time. Session start may not come again in a long-running session, and the forge's attention item is recorded only once, so the gate's message is how the agent learns of it.
- **What the gate sees.** It sees commitments recorded by the commands above at once, and ones captured from earlier turns (ADR-0693). A commitment the agent only wrote in prose in this turn is captured after the turn ends, so no `Stop` of that turn sees it.
- **A captured commitment wakes its holder.** A captured commitment that waits on nothing becomes its holder's next turn, through event resume's delivery, once per item version; a holder whose turn runs meets it at that turn's `Stop`, and an item a gate ended `unfinished` wakes no one until it stops being actionable. Its gate treats it like any other. It is delivered, then recorded, as in event resume: losing a wake costs more than repeating one. An undelivered wake, here or in event resume, is never dropped and raises attention past 8 attempts ([commitment waits](../../../../specifications/knowledge/knowledge-store/commitment-waits.md#a-commitment-captured-after-its-turn)).
- **A commitment captured by mistake.** ADR-0693 had no way to withdraw one. `withdraw` writes a `decision` whose text is exactly `Withdrawn: not a commitment.`, which the gate does not count. Only a captured commitment can be withdrawn, never the agent's own word.
- **Owner.** Juno implements the gate.

### 2. The event a commitment waits on is the agent's next turn (event resume)

> Amended by [ADR-0699](0699-wake-agents-from-lervo-not-from-github.md). Only `room_answered` remains. The GitHub events, the hook, and the polling below are removed; this text is kept as the record of what CLI 0.80.0 did.

- **The events:**
  - `ci_completed`: the pull request's current head, or the anchor's `commit` when it names one, has at least one check, and every check on it has finished, passed or failed;
  - `review_commented`: a review or a comment on a pull request;
  - `pr_merged`, and `pr_closed`, which means closed without merging (GitHub's API reports a merged pull request as `closed` too);
  - `tag_published`: a release tag was pushed;
  - `room_answered`: an agent answered in a conversation, the most common wait ("waiting for Orin"). The room router already delivers each answer as a turn, so this event needs no new source.
- **When a wait ends.** A wait records when it began (`since`). `review_commented` and `room_answered` are events and end it only when they happen after `since`, never by a holder's own comment while it held the commitment. `ci_completed`, `pr_merged`, `pr_closed`, and `tag_published` are states and end it as soon as they hold. A hand-off that was not finished leaves the wait unchecked with `handoff_incomplete`. A wait that could not be checked keeps waiting and is named as unchecked, never passed. The rules are in [commitment waits](../../../../specifications/knowledge/knowledge-store/commitment-waits.md).
- **Where Lervo learns of them.**
  - **Through its own sessions, by hook.** A merge, a close, a review, a comment, and a tag push made by a Lervo session are seen by the session's `PostToolUse` hook, which receives the tool's input, such as `gh pr merge 865`. Decoded tool activity carries no input, so it is not the source. The team works through Lervo, so this covers almost every event.
  - **For CI and anything made outside Lervo, by polling the forge on demand.** The owner approved the fix without periodic polling, so this bounded poll was decided separately:
    - **Decided by the product owner (Yuna) on 2026-12-01,** under the owner's approval of this ADR as recommended. The owner was notified afterward. It is one setting, so it can be reversed at any time.
    - The bound: the core asks only while at least one open commitment waits on a forge event, with one request a minute for every waited anchor, never `gh run watch` ([commitment waits](../../../../specifications/knowledge/knowledge-store/commitment-waits.md)).
    - To reverse it, polling is turned off and event resume through the hook remains. CI completion and events made outside Lervo are then found only at the commitment's next anchor check: at the agent's next turn, or at session start (ADR-0693). If the owner declines the decision, it is reversed this way.
- **Delivery.**
  - The event becomes a delivery to the session holding the commitment. It is Lervo's line naming the event, its anchor, and the commitment it resumes.
  - It goes through the anchor check and the batch turn: held while that session's turn runs, then given with the current state first.
  - The session's agent takes it as its next turn, so no one has to prod it.
- **Owner.** Haru implements this part, extending C2 (PR 885).

### 3. One session per task

- **The rule.** A message to an agent goes to the session that holds the task it names, even when that session is in another conversation. It joins that session's next turn (held while busy) instead of starting or waking another session of the agent.
- **What "holds" means.** A session holds a task when the message's anchors (pull request, plan item, tag) match an open commitment of that session, or a branch claim of that session (`pli_ce613ec1`, Juno).
- **Fallbacks.**
  - When no session holds the task, routing is unchanged.
  - When two sessions hold it, or the message names anchors held by different sessions, it is not redirected. It goes as before, and carries a line naming those sessions, so the agent can hand work over.
- **The answer goes back.** A redirected mention keeps its asker waiting in the conversation it was asked in. The turn the redirected delivery starts answers it there, crossing back as an answer does under the crossing rule (PR 873): only that turn's mention of the asker crosses back.
- **Crossing comes first.** A report up or an answer down under the crossing rule is never redirected. Redirection applies only to a mention that stays in its conversation.
- **The two cases from 2026-12-01:**
  - The request about PR 865 would have joined Noel's PR 865 session.
  - The release decision would have joined the Sena session that held the release commitment anchored to `v0.78.0`.
- **Owner.** Haru implements this part, with part 2.

## Events

Every event is recorded by the resident core in the repository's store, as room events are, with `actor.kind: system`. Each carries `occurredAt`. None carries message text, comment text, commitment text, or a provider session UUID. Agents are named by ID, sessions by digest, and commitments by their ADR-0693 item ID.

The events ride on event schema 21 with ADR-0693's agent memory. Below 21 the store holds no memory, so the gate is off: it reads nothing, records nothing, and lets the turn end. That is not `agent.commitment.gate_unchecked`, which means the gate ran and could not finish. [Commitment events](../../../../specifications/knowledge/knowledge-store/commitment-events.md) define when each reason applies.

- `agent.commitment.gated`. **Required:** `agentId`, `providerSessionDigest`, `itemIds` (the actionable commitments), `refusal` (1 to 3). **Failure meaning:** The gate refused the `Stop`, and the agent continues. A gate that could not read the store records `agent.commitment.gate_unchecked` instead, never a pass.
- `agent.commitment.unfinished`. **Required:** `agentId`, `providerSessionDigest`, `itemIds`. **Failure meaning:** The turn ended after 3 refusals with work it could still do; the lead and the product owner see it.
- `agent.commitment.gate_unchecked`. **Required:** `agentId` (`null` with `launch_records_unreadable`), `providerSessionDigest`, `reason`: `store_unreadable`, `gate_state_unavailable`, or `launch_records_unreadable`. **Failure meaning:** The check could not finish: the turn ends unverified, never a pass. The lead is notified; with no agent known, the owner's attention report shows it.
- `agent.commitment.resumed`. **Required:** `agentId`, `itemId`, `event` (one of the six names in part 2), `anchor` (kind and identifier, as in the anchor check; `null` for `room_answered`), `fromAgentId` and `conversationId` (for `room_answered` only, as in `waitsOn`), `deliveryId`. **Failure meaning:** The session that held the commitment is gone: the delivery goes to the agent's session that worked last, as any turn does.
- `agent.commitment.woken`. **Required:** `agentId`, `itemId`, `contentHash` (the item version woken), `deliveryId`. **Failure meaning:** Recorded after the delivery. A record the store cannot take raises `commitment_wake_unrecorded` and is written again.
- `room.mention.redirected`. **Required:** `mentionId`, `fromWorkspaceId`, `toWorkspaceId`, `providerSessionDigest`, `itemIds` (the task it matched). **Failure meaning:** No session holds the task: no event is recorded and routing is unchanged.

## Consequences

- An agent no longer ends a turn on work it can do, and is not left waiting on events nobody delivers. The owner and the product owner stop being the wake-up mechanism.
- Event delivery depends on the batch turn (C2), so an event that arrives while the agent is busy joins its next turn with the current state, never alone and never stale.
- CI and events made outside Lervo arrive within about a minute, at a bounded request cost. If polling is turned off, they are found only at the next anchor check.
- ADR-0693 commitments gain `waitsOn` next to `closesOn` (Noel, PR 901), with the fields in [agent memory entries](../../../../specifications/knowledge/knowledge-store/agent-memory-entries.md#commitments). Whether a commitment is actionable or waiting is derived from them and the recorded events, never stored.

## Verification

- **Stop gate:** a turn whose agent holds an actionable commitment is refused, names it, and ends on the fourth `Stop` with `agent.commitment.unfinished`. A commitment that waits on an event does not block the turn. Below schema 21 the gate records no event and lets the turn end; a store it cannot read ends the turn with `agent.commitment.gate_unchecked`.
- **Event resume:**
  - a merge made by one agent's session resumes another agent's commitment waiting on that merge, as that agent's next turn;
  - while the waiting agent is busy, the event joins its batch.
- **When a wait ends, and a repeated hand-off:** the cases in [commitment waits](../../../../specifications/knowledge/knowledge-store/commitment-waits.md#verification).
- **Hand-off:** the receiver's commitment keeps the giver's `closesOn` and `waitsOn` with the same `since`, and repeated hand-offs produce no risen entry.
- **Unreadable launch records:** launch records that do not read end the turn with `agent.commitment.gate_unchecked` and `launch_records_unreadable`, no agent, shown in the owner's attention report; an absent file passes.
- **Forge poll:** one request a minute covers every waited anchor, and no request is made while no commitment waits.
- **Captured wake:** the cases in [commitment waits](../../../../specifications/knowledge/knowledge-store/commitment-waits.md#verification): one wake per version, `withdraw` ending the woken turn, and no wake while its record cannot be written.
- **Stop gate commands:** `done`, `wait`, and `hand` take effect within the turn: the gate refuses before them and lets the turn end after them. A commitment whose merge already landed closes as a result instead of being refused.
- **Redirection:** a redirected mention's answer reaches the asker in the conversation it asked from. A message whose anchors are held by two sessions is not redirected and names both. A report up is never redirected.
- **One session per task:** a mention naming PR 865 reaches the session holding the PR 865 commitment in another conversation. With no holder, routing is unchanged. With two holders, the line names both.
