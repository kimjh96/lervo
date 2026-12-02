# Sent work

Status: `proposed`
As of: 2026-12-02

This page holds the stored state and failure meaning of work that one conversation sends to another, as [ADR-0698](../../../../decisions/coordination/conversations/agent-organization/0698-hold-sends-over-a-limit-and-never-lose-one.md) decides, and what happens in an upgrade or a rollback. [Lervo ADE rooms](../ade-rooms.md), "How an agent sends work to a teammate's conversation", describes the flow.

## State, events, privacy, and failure meaning

- **State:** `room-sends/`, directory mode 0700 and files 0600, on this host only.
  - A message file: send ID, target conversation, title, sender's ID, name, and role, source conversation and relation, text, and time.
  - The index, per send: state (`queued`, `held`, `offered`), reason, `notBefore`, batch, offers made, and file sizes. Per batch: delivery ID, members, digest, size, and when it was first and last offered and asked for, with its text in its own file. Saved batches count toward the size limits. Per place: the sender, the time, and the batch. Per direction of one agent: the two conversation IDs, send times, the repeats, and the hold count. The last 1,024 received send IDs.
- **Privacy:** the text stays in the message and batch files until the provider has it, and a long message for 7 days in the recipient's worktree. It is never in an event, in attention, or in a log.
- **Events:** none are new.
- **Room line:** `work_held`, in the sender's conversation, with the title, reason, and `notBefore`. A line counts as shown only when an answer shows it. One that comes too late for its turn's answer comes with the session's next answer.
- **Attention:** `room_sends_held` (a loop, an overdue or unconfirmed send, a paused lead, or a store half full; Lervo debt), `room_sends_unreadable` (a file set aside; the owner removes it once seen), and `room_send_undeliverable` (nowhere to deliver or return it).
- **Failure codes:** `conversation_send_not_stored` and `conversation_sends_unreadable`. In both, the send is not recorded and must be sent again. `conversation_send_limited` and `conversation_send_loop_limited` are no longer produced.

## Upgrade and rollback

- The new core copies each entry of `room-sends.json` into `room-sends/`, and removes it from the old file after the copy is written. It keeps doing so while an old CLI may still write there. It counts old entries of the past hour toward the limits.
- An old core may have handed over a copied entry under another delivery ID. That send can arrive twice.
- An old core never reads `room-sends/`. A send that the new CLI records while an old core runs waits for the new core, and can wait an hour, because the new core did not see the sender's turn end.
- After a rollback, the messages stay in `room-sends/` until a newer CLI runs again.
