# ADR-0698: Hold sends over a limit, and never lose one

Status: `proposed`
Decision date: 2026-12-02
Amends: [ADR-0657](0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) (the hourly limit and the pending send), [ADR-0670](0670-let-a-lead-send-work-between-its-own-conversations.md) (the loop limit)
Follows: ADR-0697 in pull request 943 (hold, never drop), which is not in `main` yet. This change does not depend on it.

## Context

`lervo workspace send` gives work to another conversation. On 2026-12-02 its loop limit refused work that the main conversation sent to its sub-conversations. The limit counts three sends in a row, in any direction. So three sends from a parent to its children count as a loop, even when no child has sent anything back.

A refusal is one of six ways a send can be lost or stopped today:

| What happens                                       | Result                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| A send is over the hourly limit or the loop limit  | It is refused                                                         |
| A 17th send waits                                  | The oldest is deleted                                                 |
| A send waits longer than an hour                   | It is ignored, and deleted at the next write                          |
| The file cannot be read, or one entry is malformed | The next write replaces it, and what could not be read is lost        |
| The core hands a send to the session host          | It is deleted before anyone knows that the session received it        |
| Two sends run at the same time                     | Both can pass the loop limit, because the check runs outside the lock |

## Decision

### Record first

- The command always records the send. The limit check and the write happen under one lock.
- It answers `queued`, or `held` with a `reason` (`hour` or `loop`) and `expectedAt`.
- It still fails when the request itself is invalid (wrong caller, no lead, its own conversation) or when the send could not be written to disk. It never fails because of a limit.

### Keep until received

- Each send gets one delivery ID when it is recorded, and keeps it.
- A send leaves the store only when the session host reports, by `decoder.send` with that delivery ID, that it is writing the send to the session.
- A send that was handed over and not reported is offered again with the same ID, after 5 minutes and then up to an hour apart. The session host already ignores an ID that a session took, so a repeat does not reach the agent twice.
- One gap remains. If the core and the session host both end between the write and the store's update, the agent can receive that send twice. This ADR chooses twice over never.
- A delivery that falls out of the core's in-memory list of 256 (`RECOVERED_KEPT`) is offered again in the same way.
- A send whose sender's turn never ends goes out an hour after it was recorded.
- A send to a conversation that was retired goes back to its sender with its text. If the sender has no session either, it stays in the store and in attention.

### When a held send goes out

- **`hour`:** at most 24 turns of work go out for one agent in any hour. A held send goes out when the window slides. Everything due for one recipient goes out together and uses one place.
- **`loop`:** it goes out when the owner speaks in, or another agent sends into, a conversation of the run. Otherwise it goes out when its wait ends.
- A newer send never passes an older held one to the same recipient. It joins that hold.
- Everything due for one recipient is one batch, newest first. It uses the waited batch that `main` already has, and each message is marked "Held N min."

### What counts as a loop

- A send's depth is one more than the deepest send of the run that reached the conversation it comes from. So `A` to `B` is 1, the answer is 2, and the next is 3.
- Any number of sends from a parent to its children stay at the parent's depth. So handing out work from one parent cannot reach the limit by itself.
- A send deeper than 6 is held. Six matches ADR-0697's streak.
- The first wait is one hour. It doubles each time the same run is held again, up to 24 hours. Time alone never ends the run while it is active, so a loop slows down and does not restart each hour. A run ends when the owner speaks, another agent sends into it, or nothing is sent in it for 24 hours.
- Each message released by time says: "Lervo held this as a loop (time N). If nothing changed, do not send it back."
- While a run holds a send, attention shows it, with the agent, the conversations, the number of holds, and the next release. It is Lervo debt and needs nothing from the owner.
- ADR-0697's evidence of progress is not used here yet, because it is still being rewritten. Once it is in `main`, a commit or a push by the sender can start a new run. This is a follow-up.

### At the bound

- A recipient keeps 64 sends in full. The host keeps 128, and 8 MiB of text.
- Past that, the oldest merge into a count per recipient and sender. The recipient reads "And N older messages from X were held and only counted. Ask them to repeat what you need." The sender's next `send` answer says which of its sends were counted. Attention shows the count.

### A file that cannot be read

- It is renamed beside the store, as `room-routing.json` is, and attention shows it. If it cannot be renamed, nothing is written and the command fails with `conversation_sends_unreadable`.
- A malformed entry is copied to a file set aside, and the other entries go on.

### The store is a new file

- The store becomes `room-sends-v2.json`. Older CLI versions rewrite `room-sends.json` whole and delete entries over an hour old and past 16. During an upgrade, or after a rollback, that would delete held sends.
- The new CLI moves what it finds in `room-sends.json` into the new file. It writes the new file before it removes anything from the old one, and the send IDs make a repeat harmless.

### A quiet host

Timers alone are not enough. The core can give the session host a delivery only in the answer to a decoder request. When no session writes anything, there is no such answer, so nothing goes out. Event resume and recovered deliveries have the same gap today. The core cannot push an unknown message either: the session host ends the link on a message it does not know.

- **This change (CLI):** the core checks what is due on every decoder answer and on a timer. What the timer finds waits for the next answer.
- **The session host and protocol change that closes the gap:** the core advertises `deliveries.watch`. A session host that asks for it receives `core.deliveries` when something is due, with no decoder request. It belongs to the ADE Engineer.
- **Until that ships:** a held send on a fully quiet host goes out when any session next writes. It is kept, and it can be late. `pli_90aa3fbe` stays open until both parts are in `main`.

## State, events, privacy, and failure meaning

- **State:** `room-sends-v2.json`, mode 0600, on this host only. A send holds its ID, delivery ID, target conversation, lead and session, title, sender ID, sender name and role, source conversation, text, and times, plus the held reason and due time while held, and the offer count once offered. A run holds agent IDs, conversation IDs, depths, times, and its hold count. Counts hold IDs and numbers.
- **Privacy:** the text stays in the store until the session receives it, as today, now longer than an hour when held. It is never put in an event, in attention, or in a log.
- **Events:** none are new. The existing `room.mention.delivered` is recorded on delivery.
- **Room line:** `work_held`, in the sender's conversation, with the title, reason, and expected time.
- **Attention:** `room_sends_held` (Lervo debt), `room_sends_unreadable` (the owner removes the file once seen), `room_send_undeliverable` (no session of the target or the sender).
- **Failure codes:** `conversation_sends_unreadable` and `conversation_send_not_stored` (the send is not recorded, so the caller must send it again). `conversation_send_limited` and `conversation_send_loop_limited` are no longer produced.

## Not changed here

- The command still checks the caller with `LERVO_AGENT_ID`. `workspace start` and `workspace done` do the same, so all three move to the launch record together in a follow-up.
- Pending starts (`room-starts.json`) drop the oldest of 16 and those over an hour old in the same way. They are a separate follow-up.

## Consequences

- A limit delays work and never loses it.
- A parent can correct its children as often as it needs, within 24 turns of work an hour.
- A real loop slows to one exchange a day and stays visible.
