# ADR-0824: Resume a native conversation's transcript read after a mark

Status: `accepted`
Decision date: 2026-12-17
Amends: [Lervo ADE core link](../../../specifications/execution/product-surfaces/ade-core-link.md) (`transcript.read`)
Related: ADR-0821 (a bound on a transcript's size, pull request #1727, not merged yet), pli_d2de9232 (#1730, a conversation index carried to the session that continues it), pli_9726f2c7, rule_e340d7b8

## Context

The session host rebuilds a native conversation's index from the provider's own transcript with `transcript.read`, page by page from offset 0 ([Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index)). The core kept a reader between pages, so one read went through the file once. Nothing let a later read start where an earlier one ended. Every open after a restart of the core or the session host, and every page the core had no reader for, read the transcript from its first line again: the core skipped `offset` items by decoding every line before them.

Claude Code's transcripts only grow. On 2026-12-17 the largest Lervo team transcript was 2.41 GB, 53,546 items. Opening it whole took 25 to 34 seconds of the core's time in 108 requests, though the conversation's first page came in 0.1 to 0.4 seconds, and it held the measuring process at 226 to 274 MB. The cost grew with the conversation's history, not with what changed since the last open (rule_e340d7b8).

A time is no point to resume from. A Claude Code line's own time is not always when it was written: compaction summaries and some attachments carry the time of something earlier ([work records](../../../specifications/knowledge/work-records.md), "The words a call carries"). A read from a time also cannot know the tool calls made before it whose results come after it, so it cannot show those results as a whole read does.

## Decision

**A whole read marks the points a later read may resume after. A session host that keeps the mark of its last read asks the core to read only what follows it. A mark that no longer names a point of the transcript is reported as lost, and the session host reads the transcript whole.**

- **The adapter marks.** `HostedTranscriptItem.resumeAfter` is an opaque mark an adapter may set on an item. It is set only where every item before it is final, so a read from the mark yields what a whole read yields after the item. `HostedTranscriptResuming.resumeTranscript` reads from a mark and returns null when the mark no longer names a point of the session's transcript. Only whole reads mark; a read from a time marks nothing.
- **Claude Code's mark names a line.** The transcript only grows, so a line stays where it is. The mark holds the line's start and length and the tool calls made before the line whose results have not come yet, each with the line that made it, at most 16 (`MAX_MARK_CALLS`); every line it names carries a SHA-256 check of its last 4,096 bytes. A resumed read first reads only the end of each line the mark names that its check covers and the newline after it, at most 4,097 bytes a line and 69,649 bytes a mark, and reads the call lines whole only once every end holds, so the decoder knows the calls when their results come. A wrong mark is found lost after that bounded read, however long the lines it names (pli_899d0be8). Reading the lines whole first loaded 855,638,033 bytes for a wrong mark of 17 lines of the longest length; checking the marked line alone still loaded 805,306,494 bytes for a mark whose marked line held and whose 16 call lines did not (Orin, #1756), so mark version 1, which checked the marked line alone, reads as lost. A point with more waiting calls sets no mark, and the read's earlier mark stays the one to resume. A line whose check no longer matches or that no newline ends any more, a mark past the file's end, or a mark this reader did not make reads as lost. A mark whose line or call line is longer than the reader holds whole (`MAX_LINE_BYTES` and its newline), or of another mark version, is one this reader did not make, and is found lost before anything is read; a mark is opaque but not trusted, and reading back a length the mark claims would ask the file for more than one line can hold.
- **The core's mark names the session.** The core wraps the adapter's mark with the session ID, so a workspace whose session changed never resumes another session's transcript. A mark of another session reads as lost.
- **The protocol.** The core advertises `transcript.resume`. A session host sends `resume: true` only to a core that advertises it; the last page of such a read carries `resume: { after, settled }`, the read's latest mark and how many of its items lie before it. The items after `settled` may still change, such as a message whose turn the transcript does not yet show as over, so a later read gives them again and the session host replaces them. A later `transcript.read` with `after` starts right after the mark, and `offset` counts from there. A read whose `after` is lost answers an empty, complete page with `afterLost: true`.
- **Only the last page carries the mark.** A mark from a page in the middle of a read would be older than the read's end, and the session host keeps only one mark per conversation. A read with nothing new answers the same `after` with `settled: 0`.
- **The session host keeps one mark per session.** It stores the mark with the index position its `settled` items end at, sends `after` on the next open, replaces the items after that position, and reads whole on `afterLost`. A resumed open reads none of the index before the mark, so a range read that finds a damaged segment there drops the mark, and the next open reads whole and rebuilds the index (pli_efdaaa68, [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index)). A carry reads the earlier session's transcript whole, never after its mark, because the carried items are never read again by the next session's opens. A session host that does not keep marks costs nothing from the core's change.

## Consequences

- An open with a kept mark costs what the transcript gained since that mark, not its history.
- A transcript that was replaced or cut, a mark of an older release, and a session that changed all fall back to a whole read, the cost of today.
- A conversation past ADR-0821's bound starts a new session and so a new transcript; the session host's index of the old one is carried over (pli_d2de9232), and the first read of the new one is whole and short.
- The mark carries line offsets of the provider's file. It leaves the core only to the session host, which keeps it opaque.

## Verification

- `packages/adapter-claude/test/hosted-transcript-resume.test.ts`: a read resumed from every mark of a whole read yields what the whole read yields after it, including the result of a tool call made before the mark; a resumed read gives only what was appended; a line still being written and a read from a time set no mark; byte places hold across carriage returns and multi-byte characters; a replaced, cut, foreign, or missing transcript, or a marked line whose newline was replaced, reads as lost; a line whose last message still waits to learn whether it ended the turn sets no mark; a mark of another version, or with a line or call length of 0, above `MAX_LINE_BYTES` + 1, 2^32, or 2^40, reads as lost without a read; a mark whose call line holds but makes no call of the ID it names reads as lost; a wrong mark, whether its marked line or only its 16 call lines of the longest length are wrong, reads as lost after at most 69,649 bytes; and a point with 17 waiting calls sets no mark.
- `apps/cli/test/workspace-transcript-open.test.ts`: the core resumes a mark only in the session that gave it, finds a foreign or no longer held mark lost, and marks nothing for an adapter that cannot resume.
- `apps/cli/test/workspace-transcript-service.test.ts` and `apps/cli/test/core-link-server.test.ts`: the last page carries the mark only when asked, a read with `after` starts after it, and a lost mark answers `afterLost`.
- `apps/ade/core-link/tests/core_link.rs`: only a process that advertised `transcript.resume` hears `resume` and `after`, and the adapter maps the mark and `afterLost`; a read with `after` from any other process is lost without asking it.
- `apps/ade/session-host/src/transcript_read.rs`, `transcript_mark.rs`, and `rebuild.rs`: the session host sends the kept mark, counts `offset` from it, starts again whole on `afterLost`, replaces only the items after the mark's settled ones and keeps the next mark, and drops a mark the index no longer holds. `rebuild/tests.rs`, `index_damage.rs`, and `stored_range.rs`: damage before the mark, which a resumed open does not read, is found by a range read, which drops the mark, and the next whole open rebuilds the index; `transcript_mark.rs` also removes a mark it cannot read. `apps/ade/session-host/tests/serve.rs`: across three starts of the session host, an open reads whole, the next reads after the mark, and one after a lost mark reads whole again; and a carry reads a marked earlier index's transcript whole, so a segment damaged before the mark reads back in the next session.
- Before and after on a frozen clone of the 2.41 GB transcript, in `## Measurement` below.
- On the installed build, once the session host sends `after`: the time from opening a long native conversation to its last page, before and after.

## Measurement

Measured on 2026-12-17 on the owner's Mac, with other work running, at `nice -n 15`, on an APFS clone of the 2.41 GB transcript frozen at 53,546 core items (52,135 adapter items; the core splits long text into more items). The script, `resume-open.mjs`, drives the built `WorkspaceTranscripts` and the Claude adapter as the session host pages them, 500 items a page. Three runs of each case:

| Case                                                       | Time (ms)                | Requests | Items  |
| ---------------------------------------------------------- | ------------------------ | -------- | ------ |
| Before: whole open from offset 0                           | 33,940 / 30,664 / 25,494 | 108      | 53,546 |
| After: reopen at the last page's mark, nothing new         | 2 / 0 / 0                | 1        | 0      |
| After: reopen at a mark 2,000 adapter items before the end | 696 / 1,525 / 1,893      | 5        | 2,061  |
| Before: a new cursor for the last page (offset 53,046)     | 27,599 / 30,440 / 30,307 | 1        | 500    |
| After: a new cursor at a mark                              | 276 / 168 / 322          | 1        | 500    |

The first page of a whole open came in 441, 181, and 83 ms. Each resumed read reported no lost mark. The script's own comparison of resumed item counts mixed core and adapter items, so it says nothing; the tests above hold what a resumed read yields.

Not measured: the installed build, because no release holds the session host change yet (pli_efdaaa68); and the time from a conversation's open to its last page in the ADE.
