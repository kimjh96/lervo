# ADR-0695: Let agents finish what they take without being woken

Status: `proposed` (part 2's forge polling decided by the product owner on 2026-12-01; the owner was notified afterward)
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
- **Checked before refusing.** Before it refuses, the gate runs the anchor check on each commitment's closing condition. A commitment whose condition already holds, such as a merge that has landed, closes as a `result` (ADR-0693) instead of blocking the turn.
- **Bound.** The gate refuses at most 3 times in one turn. On the fourth `Stop` the turn ends. The agent's conversation lead and the product owner then see an `agent.commitment.unfinished` line naming the commitment. That is a backstop, never a silent pass.
- **Unchecked waits at the turn's end.** When the gate lets a turn end while a commitment's wait could not be checked, its message names each such wait and the reason, every time. Session start may not come again in a long-running session, and the forge's attention item is recorded only once, so the gate's message is how the agent learns of it.
- **What the gate sees.** It sees commitments recorded by the commands above at once, and ones captured from earlier turns (ADR-0693). A commitment the agent only wrote in prose in this turn is captured afterwards and checked at its next `Stop`.
- **Owner.** Juno implements the gate.

### 2. The event a commitment waits on is the agent's next turn (event resume)

- **The events:**
  - `ci_completed`: the pull request's current head, or the anchor's `commit` when it names one, has at least one check, and every check on it has finished, passed or failed;
  - `review_commented`: a review or a comment on a pull request;
  - `pr_merged`, and `pr_closed`, which means closed without merging (GitHub's API reports a merged pull request as `closed` too);
  - `tag_published`: a release tag was pushed;
  - `room_answered`: an agent answered in a conversation, the most common wait ("waiting for Orin"). The room router already delivers each answer as a turn, so this event needs no new source.
- **When a wait ends.** A wait records when it began (`since`).
  - `review_commented` and `room_answered` are events, so they end it only when they happen strictly after that time. A wait captured from a turn begins when that turn started, so a review or an answer that arrived during the turn ends it rather than being missed, while the answer that started the turn does not.
  - A review or comment ends a `review_commented` wait unless a session of the agent holding the commitment at that moment made it. An earlier holder's comment from while it held the commitment is excluded, such as its request for re-review, but its review after the hand-off counts like anyone's. Each giver's `decision` version names its receiver on the same subject and records when it passed the commitment on, so the check follows that chain back from the current holder to each holder's period, with no new field. A period begins when the commitment was handed to that holder and ends when that holder handed it on; the first holder's period has no start, because `since` already bounds it, and the current holder's has no end. So the current holder's review from before it received the commitment counts too. `hand` writes the receiver's commitment and the giver's `decision` with one hand-off time, so the periods meet exactly. The walk visits each hand-off version once, so a commitment that returns to an earlier holder (A to B to A) ends the walk, and both of A's periods are excluded. Every agent posts through the same forge account, so the author on the forge cannot tell them apart; the `PostToolUse` hook that sees the agent's own `gh` call records it as that agent's. A review or comment found only by polling, with no session it is attributed to, ends the wait.
  - `ci_completed`, `pr_merged`, `pr_closed`, and `tag_published` are states, so a wait on them ends as soon as the state holds, even when it held before the wait was recorded. `ci_completed` is the state of one head: a run that finishes on an older head after a push does not end it, and checks that finished on the current head before `since` do. A head with no checks yet does not end it, because the forge creates checks a few seconds after a push. A head that still has none 10 minutes after the wait began, such as when path filters skipped every workflow, makes the wait unchecked with the reason `no_checks`, never ended.
- **A hand-off that was not finished.** When one commitment is held by two agents with no giver's `decision` linking them, because `hand`'s second write failed, the receiver's wait is unchecked with the reason `handoff_incomplete`, never ended by the giver's comments. Two agents hold one commitment when their commitments share the subject and an identical `waitsOn`, `since` included, which `hand` copies; the same subject alone can be two agents' separate work.
- **A wait that could not be checked** keeps the commitment waiting, so the gate does not refuse a turn on it. It is not a silent pass: the anchor check records why it could not check, and session start names the wait as unchecked until a later check finds its outcome.
- **Where Lervo learns of them.**
  - **Through its own sessions, by hook.** A merge, a close, a review, a comment, and a tag push made by a Lervo session are seen by the session's `PostToolUse` hook, which receives the tool's input, such as `gh pr merge 865`. Decoded tool activity carries no input, so it is not the source. The team works through Lervo, so this covers almost every event.
  - **For CI and anything made outside Lervo, by polling the forge on demand.** The owner approved the fix without periodic polling, so this bounded poll was decided separately:
    - **Decided by the product owner (Yuna) on 2026-12-01,** under the owner's approval of this ADR as recommended. The owner was notified afterward. It is one setting, so it can be reversed at any time.
    - GitHub tells a client that CI finished only by webhook, which a local core cannot receive, or by being asked.
    - The bound: the core asks only while at least one open commitment waits on a forge event. It uses one request per interval for all waited anchors, every 60 seconds, so at most 60 requests an hour, about 1% of the 5,000-an-hour limit the anchor check shares.
    - The poll stops when no commitment waits. `gh run watch` is not used, because it asks every 3 seconds per run.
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

The events ride on event schema 21 with ADR-0693's agent memory. Below 21 the store holds no memory, so the gate is off: it reads nothing, records nothing, and lets the turn end. That is not `agent.commitment.gate_unchecked`, which means the gate ran and could not finish.

| Event                             | Required fields                                                                                                                                                                                                                                 | Failure meaning                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.commitment.gated`          | `agentId`, `providerSessionDigest`, `itemIds` (the actionable commitments), `refusal` (1 to 3)                                                                                                                                                  | The gate refused the `Stop`, and the agent continues. A gate that could not read the store records `agent.commitment.gate_unchecked` instead, never a pass |
| `agent.commitment.unfinished`     | `agentId`, `providerSessionDigest`, `itemIds`                                                                                                                                                                                                   | The turn ended after 3 refusals with work it could still do; the lead and the product owner see it                                                         |
| `agent.commitment.gate_unchecked` | `agentId`, `providerSessionDigest`, `reason`: `store_unreadable` when the store or a memory item in it could not be read, `gate_state_unavailable` when the gate could not read or keep its refusal count                                       | The gate could not finish its check: the turn ends unverified and the conversation's lead is notified, never a silent pass                                 |
| `agent.commitment.resumed`        | `agentId`, `itemId`, `event` (one of the six names in part 2), `anchor` (kind and identifier, as in the anchor check; `null` for `room_answered`), `fromAgentId` and `conversationId` (for `room_answered` only, as in `waitsOn`), `deliveryId` | The session that held the commitment is gone: the delivery goes to the agent's session that worked last, as any turn does                                  |
| `room.mention.redirected`         | `mentionId`, `fromWorkspaceId`, `toWorkspaceId`, `providerSessionDigest`, `itemIds` (the task it matched)                                                                                                                                       | No session holds the task: no event is recorded and routing is unchanged                                                                                   |

A forge poll that fails, such as when `gh` is missing or the forge is unreachable, records the anchor check's `anchor_forge_unavailable` attention item once and stops until the next waited commitment. The commitment stays waiting, and its next anchor check finds the run's outcome.

## Consequences

- An agent no longer ends a turn on work it can do, and is not left waiting on events nobody delivers. The owner and the product owner stop being the wake-up mechanism.
- Event delivery depends on the batch turn (C2), so an event that arrives while the agent is busy joins its next turn with the current state, never alone and never stale.
- CI and events made outside Lervo arrive within about a minute, at a bounded request cost. If polling is turned off, they are found only at the next anchor check.
- ADR-0693 commitments gain `waitsOn` next to `closesOn` (Noel, PR 901). It holds `event`; `anchor`, a pull request for the four pull-request events, a tag for `tag_published`, and none for `room_answered`; `fromAgentId` and `conversationId`, for `room_answered` only; and `since`. Whether a commitment is actionable or waiting is derived from these fields and the recorded events, never stored.

## Verification

- **Stop gate:** a turn whose agent holds an actionable commitment is refused, names it, and ends on the fourth `Stop` with `agent.commitment.unfinished`. A commitment that waits on an event does not block the turn. Below schema 21 the gate records no event and lets the turn end; a store it cannot read ends the turn with `agent.commitment.gate_unchecked`.
- **Event resume:**
  - a merge made by one agent's session resumes another agent's commitment waiting on that merge, as that agent's next turn;
  - while the waiting agent is busy, the event joins its batch.
- **When a wait ends:** a `ci_completed` wait recorded after the current head's checks finished is actionable at once; a run finishing on an older head after a push leaves it waiting. A merged pull request ends a `pr_merged` wait and never a `pr_closed` one. A review posted during the turn that captured the wait ends it; the first holder's own comment in the turn that captured its commitment, such as a request for re-review, and the answer that started the turn do not. After a hand-off, the giver's "please re-review" comment from before the hand-off does not end the receiver's wait, and a review the giver posts after the hand-off does. A commitment handed from A to B and back to A excludes A's comments from both of A's periods. A review the receiver posted before it received the commitment ends its wait. In A to B to A, A's second period starts at the hand-off from B. Two agents with commitments on the same subject but different waits are not reported as `handoff_incomplete`. A hand-off whose giver's `decision` was not written leaves the receiver's wait unchecked with `handoff_incomplete`. A `ci_completed` wait recorded right after a push, before any check exists, stays waiting, and becomes unchecked with `no_checks` if none appears within 10 minutes.
- **Unchecked waits:** with the forge unreachable, every turn end the gate allows names each unchecked wait and its reason, not only the first.
- **Hand-off:** the receiver's commitment keeps the giver's `closesOn` and `waitsOn` with the same `since`, and repeated hand-offs produce no risen entry.
- **Repeated hand-off:** after the giver's write fails, running `hand` again leaves the receiver's commitment unchanged and writes the giver's `decision` with the receiver's first `recordedAt`. A hand-off to an agent holding a different commitment on the same subject is refused with `commitment_subject_taken`, and neither agent's entry changes.
- **Forge poll:** one request a minute covers every waited anchor, and no request is made while no commitment waits.
- **Stop gate commands:** `done`, `wait`, and `hand` take effect within the turn: the gate refuses before them and lets the turn end after them. A commitment whose merge already landed closes as a result instead of being refused.
- **Redirection:** a redirected mention's answer reaches the asker in the conversation it asked from. A message whose anchors are held by two sessions is not redirected and names both. A report up is never redirected.
- **One session per task:** a mention naming PR 865 reaches the session holding the PR 865 commitment in another conversation. With no holder, routing is unchanged. With two holders, the line names both.
