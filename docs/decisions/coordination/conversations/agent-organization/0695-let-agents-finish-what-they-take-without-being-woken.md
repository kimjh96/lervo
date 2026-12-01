# ADR-0695: Let agents finish what they take without being woken

Status: `proposed`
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

Each failure needed a person to notice. The owner approved a structural fix with three parts. None of them uses periodic polling or a scheduled monitor.

## Decision

### 1. A turn does not end while its agent holds work it can do now (Stop gate)

- **The source is ADR-0693.** An agent's open `commitment` entries are its work. Each commitment names what closes it (a merge, a plan item, an answer in a conversation), and it can also name what it waits on: an event from part 2, with its anchor.
- **Actionable means not waiting.** A commitment is actionable when it waits on nothing, or when the event it waits on has already happened.
- **The gate.** The existing `Stop` hook refuses to end the turn while the agent holds an actionable commitment. The refusal names each one, and the agent continues.
- **Not valid end states:** acknowledging a commitment, saying it will be done later, or restating it. To end the turn, the agent finishes the commitment, records what it waits on, or hands it to another agent by mention.
- **Bound.** The gate refuses at most 3 times in one turn. On the fourth `Stop` the turn ends. The agent's conversation lead and the product owner then see an `agent.commitment.unfinished` line naming the commitment. That is a backstop, never a silent pass.
- **What the gate sees.** Commitments are captured after a turn (ADR-0693, within one resident cycle), so the gate sees what earlier turns committed to. A commitment made in this turn is checked at the next `Stop`.
- **Owner.** Juno implements the gate.

### 2. The event a commitment waits on is the agent's next turn (event resume)

- **The events:**
  - `ci_completed`: a pull request's or commit's checks finished, passed or failed;
  - `review_commented`: a review or a comment on a pull request;
  - `pr_merged` and `pr_closed`;
  - `tag_published`: a release tag was pushed.
- **Where Lervo learns of them.** It never polls. Instead:
  - **Through its own sessions.** A merge, a close, a review, a comment, and a tag push made by a Lervo session are seen in that session's tool activity. These are almost all of them, because the team works through Lervo.
  - **For CI only, a wait on demand.** CI completes outside every session. While, and only while, an open commitment waits on a run, the core holds one blocking wait on the forge for it, such as `gh run watch`. It holds at most one per run and 64 in all. The wait ends when the run does or when the commitment closes. Nothing runs on a timer.
  - **What is not seen.** An event made outside Lervo, such as the owner merging in a browser, is not delivered. The commitment's next anchor check finds it instead: at the agent's next turn, or at session start (ADR-0693).
- **Delivery.**
  - The event becomes a delivery to the session holding the commitment. It is Lervo's line naming the event, its anchor, and the commitment it resumes.
  - It goes through the anchor check and the batch turn: held while that session's turn runs, then given with the current state first.
  - The session's agent takes it as its next turn, so no one has to prod it.
- **Owner.** Haru implements this part, extending C2 (PR 885).

### 3. One session per task

- **The rule.** A message to an agent goes to the session that holds the task it names, even when that session is in another conversation. It joins that session's next turn (held while busy) instead of starting or waking another session of the agent.
- **What "holds" means.** A session holds a task when the message's anchors (pull request, plan item, tag) match an open commitment of that session, or a branch claim of that session (`pli_ce613ec1`, Juno).
- **Fallbacks.** When no session holds the task, routing is unchanged. When two sessions hold it, routing is unchanged and the delivery carries a line naming both, so the agent can hand one over.
- **The two cases from 2026-12-01:**
  - The request about PR 865 would have joined Noel's PR 865 session.
  - The release decision would have joined the Sena session that held the release commitment anchored to `v0.78.0`.
- **Owner.** Haru implements this part, with part 2.

## Events

Every event is recorded by the resident core in the repository's store, as room events are, with `actor.kind: system`. Each carries `occurredAt`. None carries message text, comment text, commitment text, or a provider session UUID. Agents are named by ID, sessions by digest, and commitments by their ADR-0693 item ID.

| Event                         | Required fields                                                                                                            | Failure meaning                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `agent.commitment.gated`      | `agentId`, `providerSessionDigest`, `itemIds` (the actionable commitments), `refusal` (1 to 3)                             | The gate could not read the store: the turn ends, and `agent.commitment.gate_unchecked` is recorded and shown, never a pass |
| `agent.commitment.unfinished` | `agentId`, `providerSessionDigest`, `itemIds`                                                                              | The turn ended after 3 refusals with work it could still do; the lead and the product owner see it                          |
| `agent.commitment.resumed`    | `agentId`, `itemId`, `event` (one of the five names), `anchor` (kind and identifier, as in the anchor check), `deliveryId` | The session that held the commitment is gone: the delivery goes to the agent's session that worked last, as any turn does   |
| `room.mention.redirected`     | `mentionId`, `fromWorkspaceId`, `toWorkspaceId`, `providerSessionDigest`, `itemIds` (the task it matched)                  | No session holds the task: no event is recorded and routing is unchanged                                                    |

A CI wait that fails, such as when `gh` is missing or the forge is unreachable, records the anchor check's `anchor_forge_unavailable` attention item once. The commitment stays waiting, and its next anchor check finds the run's outcome.

## Consequences

- An agent no longer ends a turn on work it can do, and is not left waiting on events nobody delivers. The owner and the product owner stop being the wake-up mechanism.
- Event delivery depends on the batch turn (C2), so an event that arrives while the agent is busy joins its next turn with the current state, never alone and never stale.
- Events made outside Lervo are delivered only through the next anchor check. This is the accepted price of no polling.
- **Open:** ADR-0693 entries gain `waitsOn` (an event name and an anchor) next to their closing condition. Noel owns that field.

## Verification

- **Stop gate:** a turn whose agent holds an actionable commitment is refused, names it, and ends on the fourth `Stop` with `agent.commitment.unfinished`. A commitment that waits on an event does not block the turn.
- **Event resume:**
  - a merge made by one agent's session resumes another agent's commitment waiting on that merge, as that agent's next turn;
  - while the waiting agent is busy, the event joins its batch.
- **CI wait:** a commitment waiting on a run holds one wait, which ends with the run; closing the commitment ends the wait. No timer exists while no commitment waits.
- **One session per task:** a mention naming PR 865 reaches the session holding the PR 865 commitment in another conversation. With no holder, routing is unchanged. With two holders, the line names both.
