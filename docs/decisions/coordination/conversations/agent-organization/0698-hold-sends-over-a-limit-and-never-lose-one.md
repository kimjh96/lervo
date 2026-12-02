# ADR-0698: Hold sends over a limit, and never lose one

Status: `proposed`
Decision date: 2026-12-02
Amends: [ADR-0657](0657-let-an-agent-hand-work-to-a-teammates-own-conversation.md) (the hourly limit and the pending send), [ADR-0670](0670-let-a-lead-send-work-between-its-own-conversations.md) (the loop limit)
Follows: ADR-0697 in pull request 943 (hold, never drop), which is not in `main` yet. This change does not depend on it.

## Context

`lervo workspace send` gives work to another conversation. On 2026-12-02 its loop limit refused work that the main conversation sent to its sub-conversations. The limit counts three sends in a row, in any direction. So three sends from a parent to its children count as a loop, even when no child has sent anything back.

A send can be lost or stopped in these ways today:

| What happens                                       | Result                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| A send is over the hourly limit or the loop limit  | It is refused                                                          |
| A 17th send waits                                  | The oldest is deleted                                                  |
| A send waits longer than an hour                   | It is ignored, and deleted at the next write                           |
| The file cannot be read, or one entry is malformed | The next write replaces it, and what could not be read is lost         |
| The core hands a send to the session host          | It is deleted before anyone knows that the session received it         |
| Two sends run at the same time                     | Both can pass the loop limit, because the check runs outside the lock  |
| A send to a busy session joins the waited batch    | Past 12 messages or 32 KiB, its text is cut from the batch             |
| A send is longer than 65,536 characters            | The session host rejects the answer that carries it, and the link ends |

## Decision

### Record first

- A limit never refuses a send. The limit check and the write happen under one lock.
- The command answers `queued`, or `held` with a `reason` (`hour` or `loop`) and `notBefore`. `notBefore` is not a promise: on a quiet host the send goes out later than that.
- The command still fails when the request is invalid, as today, or when the send could not be stored.

### One file per message

- A new directory, `room-sends/`, replaces `room-sends.json`. Each message has its own file with its text and what is needed to deliver it. `index.json` holds only metadata.
- The message file is written before the index. After a send is received, the index entry is removed before the file.
- A crash can leave a message file without an index entry. When the core starts, it adds such a message to the index as queued, so the sender who saw the command fail may see it arrive. A crash can also leave a file of a message that was received; the index keeps the last 1,024 received IDs, so that file is removed.
- A file is set aside only when its content is wrong. When a read fails, as with a permission or a busy disk, nothing changes and Lervo tries again; a command that meets it fails, so its sender knows. An index with wrong content is renamed and kept, attention shows it, and a new one is built from the message files. A message file with wrong content is kept under another name, attention shows it, and the others go on. If the index cannot be renamed, nothing is overwritten and the command fails with `conversation_sends_unreadable`.
- Nothing is merged into a count, and nothing is deleted for its age. One sender keeps at most 256 messages or 64 MiB, and the host 1,024 messages or 256 MiB, measured as bytes on disk. Past that a sender has run away, and the command fails with `conversation_send_not_stored`, so the sender knows at once and no one else is stopped. Attention shows the store from half of either bound.

### Keep until the provider has it

- `decoder.send` proves nothing: it comes before the write, and the write can fail. A send is removed only when the provider itself shows that it received that delivery.
  - Claude Code repeats each message it receives (`--replay-user-messages`). The adapter reports that repeat, and the core compares it with the digests of the batches saved for that conversation. The index keeps each digest, so a core that started since still sees the proof.
  - Nothing else counts as proof. Other output can come first, or be left over from earlier work.
  - A provider that repeats nothing never proves a delivery, so its sends stay in the store. Only Claude Code runs as a native conversation today. Another provider needs its own proof before it can.
- If the decoder closes before the repeat, the send stays. If the repeat comes while no core runs, the proof is missed: the send stays, and can arrive twice once the session host forgets its ID.
- A delivery counts as offered only when an answer to the session host carries it. Until then one copy waits in memory, apart from other agents' deliveries, and the store keeps it. A copy older than a minute is looked up again before it is carried.
- A delivery that was offered and not received is offered again with the same ID: after 5 minutes, then 10, 20, and 40, then every hour. The session host ignores an ID that a session already took, so a repeat does not reach the agent twice.
- The session host also ignores an ID when the core's answer to `decoder.send` timed out, although nothing was written. The send then stays in the store and in attention until the session host forgets that ID. `pli_bdf03617` fixes this.
- A send can arrive twice: when the core and the session host both end before the removal is written, or when an old core handed it over during an upgrade. This ADR chooses twice over never.

### Batches

- A batch is everything due for one recipient that fits in full: at most 12 messages, 32 KiB of message text, and 65,536 characters in all. One message over 32 KiB goes alone. No text is cut.
- The oldest due messages go in the first batch, newest first within it, so a later batch never holds older work than an earlier one. The rest wait for the next batch. When newer messages wait, the batch says how many, so the agent does not act on old work before it sees a "stop".
- A batch's ID, members, text, and order are saved before it is offered, and do not change once an answer carried it. Until then, newer work joins it under a new ID, so a "stop" is never left behind its "start".
- While the recipient's turn runs, nothing is saved for it and nothing is offered to it. Everything that came meanwhile goes out together when that turn ends. A turn that wrote nothing for 20 minutes counts as ended, as in #885.
- One batch per recipient waits for its receipt. An hour after the session host asked for it without a receipt, the next batch goes too, and says that an earlier one was not confirmed.
- Each message says who sent it, from which conversation, and "Held N min." Each message from the lead's own other conversation keeps its instruction to send the result back with `lervo workspace send`.
- A batch carries `members`, even for one message, so the busy-session hold of #885 leaves it whole.

### Recipient

- The lead and its session are found again at each release and each new offer, so work follows a conversation to its new lead.
- **The lead is paused:** the send waits until the agent is active again. Attention shows it.
- **The lead is retired, and the conversation has another lead:** the new lead receives it.
- **The conversation is retired, or it has no lead:** the send goes back to the sender's conversation with its text. If that is gone too, the send stays in the store, and attention shows it.

### Messages over 65,536 characters

- The text is written to `.lervo/state/room-sends/<sendId>.md` in the recipient's worktree. The delivery names that path, relative to the worktree, and tells the agent to read it before it acts.
- Before each offer, the core looks in the worktree of the recipient it has now. It writes the file again when it is missing or differs. When that check fails, as when Git takes over 5 seconds, nothing is offered to that recipient until it works.
- The text is split only when a file can never stand there: Git says that it does not ignore the path, or a directory on the way is a link. A message not offered yet is also split when its recipient has no worktree; one offered as a file waits an hour for the worktree first. Each part is its own delivery, in order, marked "Part 2 of 5. Wait for the last part before you act." A split send is removed only after its last part was received.
- The file stays for 7 days after the message was received. It is also removed with the worktree.
- Every delivery is measured whole, with Lervo's own lines, before it is offered.

### When a send goes out

- **Not held:** when the sender's turn ends. When that end was not seen, an hour after it was recorded, but never while the sender's turn runs.
- **`hour`:** at most 24 turns of work go out for one sender in an hour. A place is taken when a delivery is saved, one for each sender in it, and each part of a split message takes one. A delivery that no answer carried gives its places back. With no place free, the sender's work waits, also work that a loop's end lets go, and no other sender's does. A send is held when the sender's free places are all spoken for by work that has no delivery yet. A sender's new send never goes ahead of its own older `hour` sends.
- **`loop`:** when the owner speaks in, or another agent sends into, one of the two conversations, or after one hour. A newer send of the same sender to the same recipient joins the hold. Its sends to other conversations are not affected.

### What counts as a loop

- It concerns sends between conversations that one agent leads, as today.
- Each direction has its own count. `A` to `B` and `B` to `A` are counted apart.
- `A` to `B` is a repeat only if `B` has sent something since the last `A` to `B`. A first handoff is no repeat, and neither is a correction that `B` has not answered. A correction after an answer is one.
- The first 3 repeats in a direction go out. Each later one is held for one hour. A send that is no repeat is never held as a loop.
- A queued send counts when it is recorded. A held send counts when it is released.
- Two conversations that answer each other are held at their 9th send. A cycle `A` to `B` to `C` to `A` is held at its 13th. A parent that hands work to four children and receives their answers is never held.
- A direction's count starts over when the owner speaks in `A` or `B`, when another agent sends into `A` or `B`, or after an hour without a send in that direction. Time a send spends held does not count toward that hour.
- A held loop goes on at one round trip an hour at most. Attention shows it from the first hold, with the agent, the two conversations, and the number of holds. It is Lervo debt and waits for no one. Each message released by time says: "Lervo held this as a loop (hold N). If nothing changed, do not send it back."
- The wait does not grow. A longer wait needs ADR-0697's evidence of progress, or it would slow real work (`pli_5907f00c`).

### Failed offers

- The core checks the recipient first, so an offer that must fail never reaches the session host.
- Any other failure should show once, in the sender's conversation. Today the session host shows it in whichever session carried the offer, at each offer. The session host part changes that. Until then the growing wait between offers limits how often the line shows.

### Upgrade and rollback

- The new core copies each entry of `room-sends.json` into `room-sends/`, and removes it from the old file after the copy is written. It keeps doing so while an old CLI may still write there. It counts old entries of the past hour toward the limits.
- An old core may have handed over a copied entry under another delivery ID. That send can arrive twice.
- An old core never reads `room-sends/`. A send that the new CLI records while an old core runs waits for the new core, and can wait an hour, because the new core did not see the sender's turn end.
- After a rollback, the messages stay in `room-sends/` until a newer CLI runs again.

### A quiet host

The core can give the session host a delivery only in the answer to a decoder request. When no session writes, nothing goes out, even with a timer. The core cannot push a message that the session host does not know, because the host then ends the link.

- **CLI part:** the core checks what is due on every decoder answer and on a timer. What the timer finds waits for the next answer. A send that is 5 minutes past its time, and that no answer carried, shows in attention as `overdue`, not as `unconfirmed`. Looks that no turn's end asks for are at least 5 seconds apart.
- **Session host part (`pli_18a65535`, with `pli_bdf03617`):** the core advertises `deliveries.watch`. A session host that asks for it receives `core.deliveries` when something is due.
- They are separate pull requests, and both ship in CLI release 2. `pli_90aa3fbe` stays open until both are in `main`.

## State, events, privacy, and failure meaning

- **State:** `room-sends/`, directory mode 0700 and files 0600, on this host only.
  - A message file: send ID, target conversation, title, sender's ID, name, and role, source conversation and relation, text, and time.
  - The index, per send: state (`queued`, `held`, `offered`), reason, `notBefore`, batch, offers made, and file sizes. Per batch: delivery ID, members, digest, size, and when it was first and last offered and asked for, with its text in its own file. Saved batches count toward the size limits. Per place: the sender, the time, and the batch. Per direction of one agent: the two conversation IDs, send times, the repeats, and the hold count. The last 1,024 received send IDs.
- **Privacy:** the text stays in the message and batch files until the provider has it, and a long message for 7 days in the recipient's worktree. It is never in an event, in attention, or in a log.
- **Events:** none are new.
- **Room line:** `work_held`, in the sender's conversation, with the title, reason, and `notBefore`. A line counts as shown only when an answer shows it. One that comes too late for its turn's answer comes with the session's next answer.
- **Attention:** `room_sends_held` (a loop, an overdue or unconfirmed send, a paused lead, or a store half full; Lervo debt), `room_sends_unreadable` (a file set aside; the owner removes it once seen), and `room_send_undeliverable` (nowhere to deliver or return it).
- **Failure codes:** `conversation_send_not_stored` and `conversation_sends_unreadable`. In both, the send is not recorded and must be sent again. `conversation_send_limited` and `conversation_send_loop_limited` are no longer produced.

## Not changed here

- The command still checks the caller with `LERVO_AGENT_ID`. `workspace start` and `workspace done` do the same, so all three change together (`pli_e405d18f`).
- Pending starts (`room-starts.json`) are lost in some of the same ways (`pli_ee755579`).

## Consequences

- A limit delays work and never loses it.
- A parent hands work to any number of children without meeting the loop rule. It meets the rule only when one child has answered, and been answered, more than 3 times within an hour of each other.
- A real loop slows to one round trip an hour and stays visible.
