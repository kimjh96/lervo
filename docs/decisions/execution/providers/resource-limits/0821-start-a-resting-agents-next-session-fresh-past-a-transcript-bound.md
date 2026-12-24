# ADR-0821: Start a resting agent's next session fresh past a transcript bound

Status: `accepted`
Decision date: 2026-12-17
Amends: [Lervo ADE rooms](../../../../specifications/execution/product-surfaces/ade-rooms.md) (a member's session keeps its context for the life of the conversation)
Related: [ADR-0740](0740-compact-a-hosted-session-at-a-context-budget.md) (compaction at a context budget), [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (the working state a new session restores), [ADR-0730](../../../coordination/work-records/0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md) (a resting agent's provider ends), [ADR-0910](0910-keep-a-conversation-index-that-holds-the-only-copy.md) (the cap on indexes never removes carried items), [ADR-0678](../../../coordination/conversations/agent-organization/0678-keep-an-open-conversations-agents-in-the-hosted-launch-records.md) (the launch records on the host), pli_88888e9d, pli_4e58c4bb

## Context

An agent's hosted session keeps one provider session ID for as long as the conversation lives. When the session rests and its next turn arrives, the core resumes the same ID. Both places that continue a session keep it: `continueSession` in `apps/cli/src/workspace-room.ts` and `openWorkspace` in `apps/cli/src/workspace-open-service.ts` (`sessionId = keeps ? own.sessionId : randomUUID()`). Claude Code appends every line of a resumed session to the same transcript file. A compaction appends a boundary and a summary. It never shrinks the file. Nothing in Lervo bounded the file or started a new one.

On 2026-12-17 at 06:42Z, `~/.claude/projects` held 37 GB in 2,208 transcripts. The largest Lervo team transcripts were Eren's at 2,278 MB, Noel's at 991 MB, and Juno's at 624 MB. Transcripts of another project on the same Mac reached 3,241 MB. Over 4 to 41 days, the 22 transcripts above 200 MB grew by 7 to 314 MB a day.

Juno's 624 MB transcript shows what such a file holds:

| Measure                                   | Value          |
| ----------------------------------------- | -------------- |
| Lines                                     | 230,595        |
| Compactions                               | 213            |
| Bytes before the last compaction boundary | 622 MB (99.7%) |
| Provider data-flow and request records    | 39%            |
| Lervo hook context and hook results       | 16.6%          |
| Tool calls and results                    | 23.3%          |
| The person's and the agent's text         | 2.7%           |

A resume continues from the last compaction boundary. ADR-0740 compacts a hosted session at 200,000 tokens, so each compaction already replaces the session's context with Claude Code's summary and the working state ADR-0726 restores. Nearly all of a long-lived transcript is history no resume reads.

The file still matters in two ways:

- **It holds the conversation's text.** The core keeps no message text. The session host's conversation index is a projection rebuilt from the transcript ([Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index)).
- **Lervo's hooks read it by position.** Plan capture, owner-instruction capture, and turn judgments read the `transcript_path` a hook names, from byte offsets they keep. Cutting a transcript in place would move every position they keep.

## Decision

**When a resting agent's next turn would resume a session whose provider transcript has reached a bound, Lervo starts a new provider session under a new ID instead. The new session continues the old one, and Lervo removes the old transcript once the new session has run.**

- **The bound.** `HOSTED_TRANSCRIPT_BOUND_BYTES`, 256 MiB, is in the adapter contract beside `HOSTED_CONTEXT_BUDGET_TOKENS`. At the measured growth, the busiest agent starts a new session about once a day, and the quietest one about once a month.
- **The adapter measures.** `HostedSessionRecords.sessionRecordBytes` returns the size of the provider's record of a session, or null when the provider holds none. It replaces `hasSessionRecord`, which the null answer subsumes. `removeSessionRecord` removes that record. Only the adapter knows where its provider keeps a transcript.
- **Only a resting session starts fresh.** The core decides in `hosted-resume.ts`. A session whose provider still runs resumes as before, whatever its size. A session with no record starts under its own ID as before. A record at or past the bound starts a new session under a new ID, but only for a launcher that carries the conversation there (below). Both `continueSession` and `openWorkspace` apply the same decision.
- **Only a launcher that carries the conversation rotates.** The core lists `session.continues` among the requests it serves (`workspace.list` `commands`). A session host that carries an earlier session's index to the session that `continues` it says so with `carriesContinues: true` on `room.join` and `core.open`, and sends it only to a core that listed `session.continues`. Without it, as from a session host released before this decision or a terminal `lervo workspace open`, the session resumes as before, whatever its size. The CLI and the ADE therefore ship in either order: a core never removes a transcript whose conversation no session host has carried.
- **The new ID follows from the old.** `planSessionLaunch` in `hosted-session-rotation.ts` derives the new session's ID from the one it continues (a UUID, version 8). Two launches of the same resting agent that rotate at once choose the same session and write the same `continues`, so no provider record is left that no launch record names. A launch that reads the record after the other wrote it finds a session with no record yet, which starts under its own ID as before.
- **An ID the provider already holds is passed over.** When the provider holds a record under the derived ID, the next ID is derived from that one, until an ID is free. Every launch reads the same records, so two launches at once still choose the same session. Claude Code 2.1.354 refuses `--session-id` for a session it holds (`Session ID … is already in use`, exit code 1). Before this rule, the new session therefore never started, and its launch record already named the old session in `continues`. The next rested launch would have found the held record, taken it for a session that had run, removed the transcript of the live conversation, and resumed the unrelated one (pli_4e58c4bb). Lervo leaves the held record as it is.
- **The new session continues the old one.** The launch record names the old session in `continues`. The join and open answers carry the same field, so the session host keeps the agent's conversation in one place ([Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md#conversation-index)). A room join gives the new session its turn as the first input, as a join of a new agent does. A reopen without a turn starts it with no input, so the owner's next message is its first.
- **Work, memory, and the agent's place carry over.** They are canonical in the Lervo store (invariant 4), not in the transcript. `SessionStart` with `startup` restores the agent's working state from the agent's newest checkpoint (ADR-0726), as it does after a compaction. The provider context the new session lacks is the summary and tail of the last compaction, which ADR-0740 already bounds at 200,000 tokens.
- **The old transcript is removed after the new session runs.** When a later launch resumes the new session, the core removes the transcript its record `continues`, with the session's own directory beside it (`<id>/`, which holds its subagent transcripts and stored tool results), then drops `continues` from the record it writes. By then the new session has run at least one turn. Every hook of the old session has read what it needed, and the session host has kept its conversation. Each agent's place therefore holds at most one transcript past the bound and one under it.
- **A removal that fails is not silent.** The core holds the effect as Lervo debt: a `held_effect` attention item with effect `provider_transcript_removal`, reason `removal_failed`, and the provider session digest of the old session as its subject. The record keeps `continues`, so the next rested launch tries again and releases the debt when the removal succeeds. While the removal fails, that launch resumes the session instead of starting another, so an agent's place never holds more than one transcript past the bound.
- **Every removal is written down.** `hosted-transcript-removals.jsonl`, beside the launch records on the host, says which session of which conversation left, when, why, and how large it was, and holds nothing of the conversation ([Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md)). Lervo writes `started` before it removes anything and `removed` or `failed` after. When it cannot write `started`, it removes nothing. A line it cannot write counts as a failed removal, so the debt above is held and the next rested launch tries again. The journal is a file on the host and not a repository event, because events carry only a digest of the session ID, which does not lead a reader back to the conversation.
- **A running session removes nothing.** The core removes the old transcript only at a rested launch, where the adapter can find it. A launch into a running session passes `continues` on unchanged.

## Consequences

- Disk per agent place is bounded by about twice `HOSTED_TRANSCRIPT_BOUND_BYTES`, plus what one session writes before it next rests, and the session directories of those two sessions. Claude Code's own cleanup removes only transcripts, so the core removes a continued session's directory itself; on 2026-12-17 the team's session directories held 206 MB in 143 directories.
- Once the old transcript is gone, the session host's index holds the only copy of the conversation before the rotation. The cap on indexes therefore never removes it (ADR-0910).
- One gap remains. A launch that read the launch records before another launch wrote its rotation, and that looks for a free ID only after the other launch's provider began its transcript, passes over that ID and starts a second session. The launch would have to stay between those two reads for as long as a provider takes to start. The `continuedBy` mark keeps later launches from choosing the old session.
- A launch record that already names a held session, written by an earlier Lervo, cannot be told from a session that ran. The rule protects only rotations that happen after it is installed.
- An existing transcript past the bound starts a new session at the agent's next rested turn. Its file is removed at the turn after that.
- The provider's own conversation memory resets at a rotation, as it does at a compaction. Lervo's working state, open work, lessons, and owner rules reach the new session through its `SessionStart` and session block.
- The ADE keeps each agent's conversation across the change of session ID only once the session host carries the old session's index forward. The core rotates only for a launcher that says it does (`carriesContinues`), so a core released before the session host resumes every session as before, and transcripts keep growing until the session host that sends it is installed. The session host change is tracked apart from the core change.
- Lervo hook context makes up about a sixth of a transcript. This decision bounds the file without changing that share. Reducing the hook context each tool call carries is separate work, because ADR-0728 and ADR-0729 placed the every-reply rules there on purpose.

## Verification

- Focused tests for the decision in `hosted-resume.ts`: running, unrecorded, under the bound, and at the bound.
- Adapter tests for `sessionRecordBytes` and `removeSessionRecord` against Claude Code's transcript path.
- Tests that `continueSession` and `openWorkspace` start under a new ID with `continues` only when the launcher carries the conversation, that the next resume removes the old transcript and its session directory and drops `continues`, and that two launches rotating at once open one session.
- A core-link test that `core.open` puts `continues` in the launch only with `carriesContinues`.
- A session-host core-link test that `core.open` and `room.join` say `carriesContinues` to a core that lists `session.continues`, and never to one that does not (`apps/ade/core-link/tests/continues.rs`).
- Tests of `hosted-session-rotation.ts` that a failed removal holds the debt and resumes, and that a later removal releases it.
- Tests that a rotation passes over every ID the provider holds, that repeated launches choose the same free one, and that the held record and the old transcript keep their bytes.
- Tests that a removal is noted as `started` before it and `removed` or `failed` after it, that nothing is removed when `started` cannot be written, and that the journal is owner-only and bounded.
- On the installed build, the size of every agent transcript under `~/.claude/projects` before the release and again after each agent has rested twice.
