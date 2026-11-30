# Session replay between the shim, the session host, and the decoder

Status: `proposed`
As of: 2026-11-30

This page belongs to [session processes](session-processes.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). It is the contract between the session's shim, the session host, and the core decoder. It answers where a new session host starts receiving a running process's output, and how a frame received twice still becomes one record and causes its effects once.

## Frames

The shim sends a process's output as frames. Each frame has:

- `incarnationId`: the random ID of the process run. A resumed process is a new incarnation, under a new shim.
- `incarnationOrdinal`: the incarnation's position in the session, from 1. Each new incarnation of a session takes the next ordinal.
- `seq`: an integer that starts at 0 for each incarnation and increases by 1 with each frame, with no gaps.
- `kind`:
  - `output`: one complete line of a structured stream, without its newline. The shim cuts `output` frames at newlines only. It never decodes a line, and it never splits one across frames or joins two in a frame. Each `output` frame is therefore exactly one provider record.
  - `oversize`: a line longer than 4 MiB, such as a tool result that carries a base64 screenshot. The shim keeps only the line's byte length and its SHA-256 digest, never the line, so one line cannot fill the 8 MiB buffer. The decoder fetches that item from the provider's session record, matched as in [a gap](#a-gap): it is the item after the previous frame's item. When it cannot be matched, the conversation shows [the gap line](#the-gap-line) in its place.
  - `terminal`: a chunk of a CLI session's bytes. The core derives no record from a `terminal` frame. These frames exist only to redraw the terminal.
  - `exit`: the process's end, with its exit code or signal.
- `bytes`: the output itself, for `output` and `terminal`.
- `turnStartSeq`: the start of the turn the frame belongs to, or null before the first turn.

### The turn's start

The shim cannot tell from the stream when a turn starts, so the writer says so. An input frame carries `startsTurn`: true for an input that starts a turn, such as the owner's message to an idle agent or a room delivery that opens a turn. It is false for a card answer, a permission response, or a message written while a turn runs. Right after the shim writes an input with `startsTurn: true`, it records the `seq` that the next output frame will get as the new `turnStartSeq`. Other inputs, and a repeated `inputId` that the shim refuses as `duplicate`, leave it unchanged.

## Attaching

A writer or observer attaches with `sessionId`, `role`, `writerGeneration` for a writer, `incarnationId`, and `fromSeq`. Before any frame, the shim answers with:

- `incarnationId`: the incarnation it runs.
- `oldestSeq`: the oldest frame still in its buffer.
- `nextLiveSeq`: the `seq` the next new frame will get.
- `turnStartSeq`: the current turn's start, or the last turn's when the process is between turns, or null.
- `ended`: whether the process has ended. An ended incarnation's shim keeps its frames for 24 hours.

The shim then sends every buffered frame from `fromSeq`, and live frames after it.

## What the core has recorded

The core decoder keeps, for each session and in the same transaction as the records it stores:

- `incarnationOrdinal`, `incarnationId`, and `lastRecordedSeq`: the last frame whose records are committed.
- The decoder's state for the open turn, such as a message or tool call still being assembled, as of `lastRecordedSeq`.

The session host keeps a cursor, `incarnationId` and `deliveredSeq`, in its session index. `deliveredSeq` is the last frame the core acknowledged as committed, never merely a frame the host handed over. The host writes the cursor at every turn end and at most once per second between, by writing a temporary file and renaming it. When the cursor and the core disagree, the core's `lastRecordedSeq` wins.

## Where a new session host starts

Let `next` be `lastRecordedSeq + 1` for the core's incarnation.

1. **Ended incarnations first.** When the core's incarnation has ended and newer ones run, the session host reads each incarnation in ordinal order: the core's incarnation from `next` to its `exit` frame, then every later ended incarnation from 0 to its `exit` frame, then the running one from 0. The tails hold each cut-off turn's last output and its exit. A tail whose shim is gone is a gap, rebuilt from the session record.
2. **The same incarnation, and `turnStartSeq` is still buffered.** The session host reads from `min(next, turnStartSeq)`, as decided. The decoder starts that turn with empty open-turn state and reads the frames from `turnStartSeq` to `lastRecordedSeq` only to rebuild its state: it records nothing from them and causes no effect. From `next` on, it records as usual. It never also restores the stored state, so no frame is applied twice.
3. **The same incarnation, and `turnStartSeq` is no longer buffered, but `next` is.** Nothing was lost. The decoder restores its stored open-turn state and reads from `next`. This is not a gap.
4. **`next` is older than `oldestSeq`.** Frames were lost: there is a gap.

A gap therefore happens only when the core stayed behind by more than the 8 MiB buffer, or the shim holding the frames is gone. A long turn alone never causes one.

## Effects happen once

Some records cause effects: a mention that reaches another agent, an answer owed to a room, a card, or a notification. The decoder never causes them directly. It writes each effect into an outbox, in the same transaction as the new record that causes it. A dispatcher sends from the outbox and marks each entry sent. A frame received again creates no record and no outbox entry.

The dispatcher can still send an entry twice: it may crash after sending and before marking the entry sent. Every entry therefore carries its outbox entry ID to the receiver, which applies each ID once:

- A room delivery or mention uses the entry ID as the receiving session's `inputId`. The core drops a delivery whose ID it already recorded, and the receiving shim refuses an `inputId` it already wrote.
- An answer owed to a room and a card use the entry ID as their record ID, so a second send finds the record and changes nothing.
- A notification uses the entry ID as its Web Push `tag`, so the device replaces a notification with the same tag instead of showing a second one.

Delivery is therefore at least once, and every effect is applied once.

## A gap

When there is a gap, the session host asks the adapter's transcript reader for the missing items from the provider's session record, the same record a checkpoint carries.

- **Only what is missing.** The decoder takes from the record only the items before the first item completed in the frames from `oldestSeq`. It matches the two by the provider's item ID. For Claude Code, the managed adapter already matches an input's echo by the `uuid` it gave (`sdk-stream.ts`) and reads each message's `uuid` as its item ID (`normalize.ts`). Whether the hosted stream and the transcript carry the same `uuid` for every item is the first check in roadmap increment H12.
- **No overlap without IDs.** When the items cannot be matched by ID, the decoder takes nothing from the record. It leaves the gap, and the conversation gets [the gap line](#the-gap-line).
- **A late record.** The session record can be written later than the stream. When the record's last item and the frames' first item are not adjacent by ID, the decoder reads the record again when the turn ends. If they are still not adjacent, it leaves the gap with the gap line.
- **No effects from rebuilt items.** Until H12 confirms a provider's item IDs, items rebuilt from its record are shown but write nothing to the outbox. After that, a rebuilt item whose provider ID is new causes its effects through the outbox like any new record.
- **The watermark never goes down.** The transaction that stores rebuilt items sets `lastRecordedSeq` to `max(lastRecordedSeq, oldestSeq - 1)`. A rebuild runs only when `oldestSeq > lastRecordedSeq + 1`, so frames the core already recorded are never recorded again.

### The gap line

Wherever the conversation cannot show part of a turn, it shows one line in the quiet color, in the place of the missing part, between the item before it and the item after it:

> Part of Kian's turn could not be shown here · the turn itself was not affected

The line says that only the view is incomplete: the agent's work and its effects are unchanged. It is used for an unmatched gap, a late or unreadable session record, a shim that was gone before its tail was read, and the output of a resumed incarnation before its first input that is not recorded. It is not yet in the mockup; Mira draws it in v8.

A CLI session has no record of its screen, so after a gap the session host sends a terminal resize that makes the provider redraw.

## Resumed incarnations

A provider resumed by session ID may print earlier items of the conversation again when it starts. Such items have the provider IDs the core already holds, and the decoder drops them by those IDs. Whether `claude --resume` and `codex exec resume` print earlier items, and whether those items keep their IDs, is checked in H12. Until then, the decoder records a resumed incarnation's output only from the first item after the resumed session's own first input, and the gap line marks the part it skipped.

## Input

The input side follows [session processes](session-processes.md#inputs). Every input carries its `inputId` and `startsTurn`, and the shim writes it at most once per incarnation.

## Failure meaning

| Condition                              | Meaning                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The cursor is missing or unreadable    | The session host uses the core's `incarnationId` and `lastRecordedSeq`.                                                                                                                                                                                                                                                 |
| The core has no record of the session  | The session host reads the current incarnation from 0.                                                                                                                                                                                                                                                                  |
| The ended incarnation's shim is gone   | Its tail after `lastRecordedSeq` is a gap, rebuilt from the session record under the rules above, and `session.process.attached` records `gapFrameCount`.                                                                                                                                                               |
| Items cannot be matched by provider ID | The gap stays, and the conversation shows the gap line.                                                                                                                                                                                                                                                                 |
| The session record cannot be read      | The same.                                                                                                                                                                                                                                                                                                               |
| The outbox cannot be written           | The record's transaction fails, and `lastRecordedSeq` does not move. The decoder retries with backoff from 1 second, doubling to 60 seconds, while the shim keeps the frames. After 5 minutes of failures it raises `session_record_write_failed`, Lervo debt with no owner action; a full disk is named in the notice. |
