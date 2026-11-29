# ADR-0670: Let a lead send work between its own conversations

Status: `accepted`
Decision date: 2026-11-29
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

- **Refuse only the calling session's own conversation.** A send whose lead is the sender is allowed when it comes from another conversation's session. It is refused with `send_target_self` when:
  - the calling session names no conversation (`LERVO_CONVERSATION_ID` absent or empty), as a terminal session does, so it cannot show that it is a different session;
  - the target is the calling session's conversation; or
  - the lead's recorded session is the sender's own session in its conversation.

  A hosted session receives `LERVO_CONVERSATION_ID` at launch and keeps it, and a lead's session belongs to the conversation it launched for. A different conversation therefore means a different session; the session comparison is a second check, not the only one.

- **Name where the work came from.** The pending send records the sender's conversation, `from: { workspaceId, title }`, with the title read as the existing line titles are. The delivery opens as the sender's message, as before, and tells the lead that it sent itself the work from that conversation and reports back with `lervo workspace send`, instead of telling it to mention itself.
- **A backstop on two sessions waking each other.** A send between two conversations one agent leads is refused with `conversation_send_loop_limited` once three such sends ran in a row within the past hour. Any other agent's send into either conversation starts a new run. The hourly limit of 24 sends per agent stays. Like ADR-0657's limits, this only catches a runaway loop and never gates handing work over.

## State, events, privacy, and failure meaning

- **Pending send.** `room-sends.json`, host-local and owner-only, gains an optional `from` on a send between one lead's conversations. Each entry of the past hour's send times gains `to`, the target conversation, and `selfFrom`, the sender's conversation for such a send. Entries written before this decision lack both and never count toward a run. A reader before this decision ignores the new fields.
- **No new event.** Delivery still records the existing `room.mention.delivered`, and the conversations show the existing `work_sent` and `work_sent_from` lines.
- **Privacy.** The new fields hold conversation identifiers and a title the owner already sees. The request text stays where ADR-0657 keeps it.
- **Failure codes:**
  - `send_target_self`: the calling session leads the target from this session, or names no conversation.
  - `conversation_send_loop_limited`: the two conversations of one lead already sent each other work three times in a row; the caller does the next step where it is, or waits for a teammate or the owner.

## Consequences

- A lead resumes or redirects its own sub-conversation directly, and the product owner stops relaying for it.
- Owner messages are not visible to the host-local ledger, so they do not start a new run. The backstop may stop a fourth self-handoff within an hour even while the owner is present; the refusal is observable and the work continues where the caller is.
