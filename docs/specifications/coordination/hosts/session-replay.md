# Session replay between the broker, the session host, and the decoder

Status: `proposed`
As of: 2026-11-30

This page belongs to [session processes](session-processes.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). It is the contract between the session broker, the session host, and the core decoder for one question: where a new session host starts receiving a running process's output, and how a frame received twice still becomes one record.

## Frames

The broker sends a process's output as frames. Each frame has:

- `incarnationId`: the random ID of the process run. A resumed process is a new incarnation.
- `seq`: an integer that starts at 0 for each incarnation and increases by 1 with each frame, with no gaps.
- `kind`: `output` for a structured stream's bytes, `terminal` for a CLI session's bytes, or `exit` for the process's end, with its exit code or signal.
- `bytes`: the output itself, for `output` and `terminal`.
- `turnStartSeq`: the `turnStartSeq` of the turn the frame belongs to, or null before the first input.

### The turn's start

The broker writes every input to the process, so it knows when a turn starts. Right after it writes an input, it records the `seq` that the next output frame will get as that turn's `turnStartSeq`. A repeated `inputId`, which the broker refuses as `duplicate`, starts no turn and changes nothing.

## Attaching

### The request

A client attaches with:

- `sessionId`.
- `role`: `writer` for the session host, which also sends input, or `observer`.
- `incarnationId`: the incarnation the client last received, or null when it has none.
- `fromSeq`: the first frame the client asks for.

### The answer

Before any frame, the broker answers with:

- `incarnationId`: the current incarnation.
- `oldestSeq`: the oldest frame still in its buffer.
- `nextLiveSeq`: the `seq` the next new frame will get.
- `turnStartSeq`: the current turn's start, or the last turn's when the process is between turns, or null.
- `gapFrameCount`: the number of frames asked for that are no longer buffered.

The broker then sends every buffered frame from the effective start, and live frames after it.

## Where a new session host starts

### The cursor

The session host keeps a cursor for each session in its session index: `incarnationId` and `deliveredSeq`, the last frame it handed to the core decoder.

- It writes the cursor at every turn end, always.
- Between turn ends, it writes it at most once per second.
- It writes a temporary file and renames it over the index entry, so a crash leaves the old cursor or the new one, never a torn one.
- It never writes the cursor once per frame, which would cost a disk write for every frame.

After a restart, the session host receives at most about one second of frames again. The decoder skips them by its stored `lastRecordedSeq`, defined below.

### The start

- **Same incarnation.** When the cursor's `incarnationId` is the broker's current one, the session host asks for `fromSeq = min(deliveredSeq + 1, turnStartSeq)`. With no turn yet, it asks for `deliveredSeq + 1`.
- **New incarnation, or no cursor.** The session host asks for `fromSeq = 0` of the current incarnation.

The decoder therefore always reads a turn from its beginning, which is what it needs to rebuild the turn's state. The decoder skips the part it already recorded.

## A gap

There is a gap when `fromSeq` is older than `oldestSeq`, and `gapFrameCount` is `oldestSeq - fromSeq`. In practice this happens when a turn's output is longer than the 8 MiB buffer, so the buffer no longer holds `turnStartSeq`. Only then does the turn come from the provider's session record.

1. The session host asks the adapter's transcript reader for the turn's items from the provider's session record, the same record a checkpoint carries.
2. The decoder stores them.
3. The session host continues at `oldestSeq`.

The process is not stopped for a gap. A CLI session has no record of its screen, so after a gap the session host sends a terminal resize that makes the provider redraw.

## Duplicates stop at the core decoder

The core decoder drops repeated frames. It is the one place that makes messages, so one check there covers every path. The session host does not filter repeats and passes every frame on: it can hand a frame to the decoder and die before it writes its cursor, and only the receiver can close that window.

The decoder stores each session's `(incarnationId, lastRecordedSeq)` with the message records, in the same transaction, and when it opens a session it reads that value and skips every frame whose `seq` is at or below it. A transaction holds every record derived from the frames it covers and the new `lastRecordedSeq`, so a crash keeps both or neither. A value kept only in memory would be lost when the core restarts, and the frames received again would be recorded twice. A frame of another incarnation is never skipped, because a new incarnation starts again at 0.

Items rebuilt from the session record after a gap have no `seq`. The transaction that stores them sets `lastRecordedSeq` to `oldestSeq - 1`. Where the provider gives an item its own ID, such as a message ID, the decoder also stores that ID with every record, from frames and from the session record alike. It drops an item whose provider ID it already has, which covers an item that appears both in the rebuilt part and in a buffered frame. Which provider items carry such an ID is checked in roadmap increment H12. Until a provider's IDs are confirmed, such an item can show twice after a gap.

## Input

The input side keeps the rule in [session processes](session-processes.md#input-arrives-once). Every input carries its `inputId`, and the broker writes it at most once per incarnation. A session host that lost its connection while sending sends again with the same `inputId`.

## Failure meaning

| Condition                                | Meaning                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The cursor is missing or unreadable      | The session host starts from frame 0 of the current incarnation, and the decoder skips what it already recorded.                                                                                                    |
| `incarnationId` is unknown to the broker | The process the cursor named has ended. The session host starts from frame 0 of the current incarnation, or the session resumes as [session processes](session-processes.md#when-the-process-really-ended) defines. |
| A gap                                    | The turn is rebuilt from the session record, and `session.process.attached` records `gapFrameCount`.                                                                                                                |
| The session record cannot be read        | The rebuilt part is missing. The conversation shows one quiet line saying part of the agent's turn could not be shown, and the turn continues.                                                                      |
