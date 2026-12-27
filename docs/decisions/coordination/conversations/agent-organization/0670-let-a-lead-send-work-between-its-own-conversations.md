# ADR-0670: Let a lead send work between its own conversations

Status: `accepted`
Decision date: 2026-11-29
Amended by: [ADR-0698](0698-hold-sends-over-a-limit-and-never-lose-one.md) (hold over a limit, never refuse or lose a send; superseded by ADR-0700), [ADR-0763](0763-name-a-crossed-turns-relation-from-the-conversation-links.md) (a crossed turn's relation comes from the conversation links, not its closing lines; `own` is retired)
Amended by: [ADR-0700](../../work-records/0700-call-agents-only-when-work-changes.md) (no `workspace send`, no count of sends)
Amends: [ADR-0657](0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) (`send_target_self`), [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md)
Related: [ADR-0666](0666-let-a-conversation-hold-sub-conversations.md), [ADR-0641](0641-let-agents-mention-each-other-in-core-rooms-and-keep-their-own-context.md)

## Context

ADR-0657 refused `lervo workspace send` whenever the sender led the target conversation (`send_target_self`). The rule assumed that an agent and a conversation it leads are the same session. ADR-0666 broke that assumption: an agent that opens a sub-conversation leads it from a new session, while its session in the parent conversation keeps running. The two sessions are different, yet the guard compared agents.

The axli rebuild transcripts of 2026-11-28 and 2026-11-29 show what followed:

- At 14:18 on 11-28, Machining, in its main-conversation session, tried to resume the verifier conversation it leads. Lervo refused, and Machining asked the product owner Bora to send the line instead. The verifier conversation stayed idle until then.
- At 01:41 on 11-29, Machining could not pass two decisions to its design-notes conversation. Bora relayed them under the header "From Bora, relaying for Kian (Lervo refuses a lead's message to their own conversation)".
- At 12:19 on 11-28, Bora hit the same refusal sending to a conversation Bora leads.

The product owner became a router for one agent's own sessions, which ADR-0641 rules out, and the room read as an agent messaging itself.

## Decision

### Refuse only the calling session's own conversation

A send whose lead is the sender is allowed when it comes from another conversation's session. It is refused with `send_target_self` when:

- the calling session names no conversation (`LERVO_CONVERSATION_ID` absent or empty), as a terminal session does, so it cannot show that it is a different session;
- the target is the calling session's conversation; or
- the caller holds no recorded session in its conversation, or the lead's recorded session is that session.

A hosted session receives `LERVO_CONVERSATION_ID` at launch and keeps it, and a lead's session belongs to the conversation it launched for. A different conversation therefore means a different session; the session comparison is a second check, not the only one.

### Name the conversations by how they relate, not by who sent

The owner found "Sent by Kian" odd in a conversation Kian itself opened: between one lead's conversations, what matters is where the work came from.

- The relation is read from the sub-conversation links ADR-0666 already records: `sub` when the sending conversation is a sub-conversation of the target, `parent` when it is the target's parent, and `own` otherwise.
- The pending send records the sender's conversation, `from: { workspaceId, title, relation }`, for as long as the send waits. No durable record gains a field.
- The `work_sent` and `work_sent_from` lines keep their codes and gain a `relation` parameter, seen from each conversation: the sending one names the target as its `sub` or `parent`, and the receiving one names the source.
- The ADE words them as "From the parent conversation <title>" or "From the sub-conversation <title>" and keeps the agent's name only for a send from another agent. An ADE that does not know the parameter shows the earlier wording.
- The delivered text says the work comes from the lead's parent or sub-conversation, without naming the lead to itself, and asks for one send back when the work is done. A mention cannot report back here: ADR-0666 reports cross only to a different agent that started the sub-conversation.

### A backstop on one lead's sessions waking each other

- A send between conversations one agent leads is refused with `conversation_send_loop_limited` once three such sends ran in a row within the past hour. The count spans all the conversations the agent leads, so a cycle through three conversations is one run.
- Another agent's send, or the owner's turn, in any conversation the agent's sends of the hour touch starts a new run.
- The core link sees each turn the owner types, as opposed to one a delivery carries, and notes it. A turn counts as the owner's only when it carries no `deliveryId`.
- Every turn the core hands out carries a `deliveryId`, including the first turn of a conversation an agent started with `lervo workspace start`: the session host starts that conversation's session from the start's delivery. So opening a sub-conversation never starts a new run for its lead.
- The hourly limit of 24 sends per agent stays.
- Like ADR-0657's limits, this only catches a runaway loop and never gates handing work over.

### Name where a crossed turn came from

A room view hides a delivered `peer_message`, since the mention it repeats is already in the timeline. Work sent from another conversation, a sub-conversation's report and its answer, and a started conversation's first turn repeat nothing there, and this decision makes such turns more frequent.

- The core therefore gives such a peer message an optional `origin`: the `workspaceId` it came from and, between one agent's own conversations, its `relation`.
- The interface keeps such a message and names the conversation from its own list, so a renamed conversation shows its current title.
- Both peer message schemas forbid unknown fields, so an older session host would refuse the item. The core sends `origin` only to a session host that asks with `peerOrigin` on `decoder.open` or `transcript.read`, and advertises `decoder.peer_origin`.
- A live turn takes `origin` from its delivery. A transcript read back takes it from the delivered turn's last line, `Sent from conversation <workspaceId>.`, and the relation from the closing line before it.
- Only those two final lines, which Lervo appends after the sender's message, count: the same lines inside a message never name an origin, because Lervo's own closing lines always follow the message.
- A turn the owner types in the full envelope form is read as a delivery already, and the owner is trusted.

## State, events, privacy, and failure meaning

- **Pending send.** `room-sends.json`, host-local and owner-only, changes as follows:
  - It gains an optional `from` (`workspaceId`, `title`, `relation`) on a send between one lead's conversations.
  - Each entry of the past hour's send times gains `to`, the target conversation, and `selfFrom`, the sender's conversation for such a send.
  - The owner's newest turn in a conversation is kept as one entry with `agentId` `owner` and `to`, which no agent ID can equal.
  - Entries written before this decision lack both and never count toward a run. A reader before this decision ignores the new fields.
- **File lock.** Every writer reads and rewrites the whole file: `lervo workspace send`, the core link dropping a delivered send, and the owner's turn.
  - Each holds an owner-only SQLite lock, `room-sends.json.lock`, while it does. Otherwise two overlapping writes from different processes would silently drop one of them, such as a send still waiting for delivery, and the owner's turns would make that overlap frequent.
  - A writer waits up to two seconds for the lock without blocking the core link. When the wait runs out, the send fails visibly, and a missed owner turn only leaves the backstop where it was.
- **Protocol.** `decoder.open` and `transcript.read` gain the optional `peerOrigin`, and the peer message content and item gain the optional `origin`. A session host that does not send `peerOrigin` receives exactly what it did before.
- **Delivered text.** A turn that crosses from another conversation ends with the line `Sent from conversation <workspaceId>.`, which holds an identifier the agent already sees in its room block.
- **No new event.** Delivery still records the existing `room.mention.delivered`, and the conversations show the existing `work_sent` and `work_sent_from` lines, with the optional `relation` parameter.
- **Privacy.** The new fields hold conversation identifiers and a title the owner already sees. The request text stays where ADR-0657 keeps it.
- **Failure codes:**
  - `send_target_self`: the calling session leads the target from this session, or names no conversation.
  - `conversation_send_loop_limited`: one lead's conversations already sent each other work three times in a row. The caller does the next step where it is; the run ends when the owner speaks or another agent sends in one of them, or an hour after it began.

## Consequences

- A lead resumes or redirects its own sub-conversation directly, and the product owner stops relaying for it.
- A turn the owner types in a terminal session, outside the core link, is not seen, so it does not start a new run. The refusal is observable, and the work continues where the caller is.
