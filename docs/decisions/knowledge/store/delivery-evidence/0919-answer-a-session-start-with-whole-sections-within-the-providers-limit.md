# ADR-0919: Answer a session start with whole sections within the provider's limit

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (what the session block carries, and what its size notice counts)
Amended by: [ADR-1219](1219-tell-running-agents-the-instructions-written-since-they-began.md) (the sections of a start and the order they are given up in)
Related: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (rule parts at a start), [ADR-0900](0900-settle-every-delivery-that-waits-to-be-observed.md) (how a delivery is observed), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#session-start)

## Context

Claude Code gives a hook's answer to the model whole up to 10,000 characters. A longer answer goes to a file, and the model sees only its first 2 KB. Lervo's base handler joined three texts, the restored state, the base block, and the room text, and bounded two of them alone. Nothing bounded the whole.

The recorded starts of the `lervo` repository's Claude sessions from 2026-12-21 to 2026-12-23 were joined with their delivery records. Of 16 transcripts, 14 matched, with 1,353 starts that delivered memory.

| Starts                       | Count | Lessons sent in full | Settled `observed` | Settled `unknown` | Not settled |
| ---------------------------- | ----: | -------------------: | -----------------: | ----------------: | ----------: |
| Answer cut to its first part |   467 |                1,172 |                 84 |             1,070 |          18 |
| Answer whole                 |   886 |                2,543 |              2,469 |                18 |          56 |

- **The record did not claim the lost lessons as seen.** `knowledge.delivery.recorded` lists them as loaded, the transcript check then settles them as unknown, and a later answer sends them again, at most three times. The session still worked without them until then.
- **The room text was the largest part.** In one session's last six cut starts, answers measured 10,094 to 10,577 characters, and the room text was about 5,300 of them. Most of it is guidance on handing work over, which is the same at every start.
- **Few rule or lesson breaks trace to this.** A reviewer's reading of 21 lesson breaks found one that a cut start explains. This decision repairs delivery and does not predict fewer breaks.

## Decision

- **One limit for the whole answer.** The base handler's answer stays within the `contextCharacterLimit` that the provider's adapter declares: 9,000 characters for Claude and 4,000 for Codex.
- **Whole sections.** The answer is a list of named sections. When they do not fit, whole sections are left out until they do. No section is cut in the middle by this limit.
- **A fixed order of giving up.** The room guide goes first, then the team, the repository headline, other sessions, the work list, the plan, what was left off, and who the agent is. The epoch, the lines that name what the start could not bring, and the knowledge, whose delivery is recorded, stay longest.
- **Knowledge is chosen within the room it will have.** Its delivery is recorded before the answer is put together, so the room is set first: the provider's limit less the longest notice. A rule for every action that does not fit there comes in full with a later answer and is not recorded as delivered here. The start counts it. The notice lists names up to 500 characters and otherwise counts the sections.
- **What is left out is named.** A last line names each section left out, gives the reason, and names an owner-only file with their full text, `.lervo/state/terminal-integration/session-start/<session key>.md`. When that file cannot be written, the line says so with the code `session_start_omitted_unwritten`.
- **The file does not pile up.** Each session has at most one. A start that leaves nothing out removes it, and a file older than 30 days goes with any start that writes one. The directory is reached through no link.
- **The room guide moves to the session block.** A launch that carries the block puts the guide in the system prompt and its digest in the launch's evidence. The room text leaves the guide out while the digest matches, as it does with the agent's instructions. Other sessions keep the guide in the room text.
- **The size notice leaves the guide out.** `session_block_large` asks for shorter rules or instructions, and neither shortens the guide.

The sources are `apps/cli/src/session-start-sections.ts`, `apps/cli/src/session-start-omitted.ts`, `apps/cli/src/room-guide.ts`, `apps/cli/src/terminal-session-start-hook.ts`, `apps/cli/src/hosted-session-prompt.ts`, and `apps/cli/src/terminal-integration-directory.ts`.

## Consequences

- A session launched by an earlier release has no guide in its system prompt. Its starts print the guide when there is room and otherwise leave it in the file, until the conversation is reopened.
- A Codex session has no session block, so at 4,000 characters its start usually names the guide instead of printing it.
- On Codex, a rule longer than the room, a little under 3,000 characters less the other knowledge, waits for a later answer even at a start that leaves nothing else out. A Codex prompt delivers anew and can defer it again, so it can arrive only with the turn's first tool call.
- The system prompt grows by the guide, about 4,000 characters, once per request prefix instead of once per start. A release that changes the guide makes the next launch cache the conversation again.
- The restored state no longer has its own final cut, which could end it in the middle of a line. Its parts keep their own bounds.

## Verification

- `apps/cli/test/session-start-sections.test.ts` covers an exact fit, the order of giving up, the notice counting toward the limit, and knowledge that fills its room beside the longest notice.
- `apps/cli/test/session-start-omitted.test.ts` covers when a session's file is removed.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts` defers a rule that passes the room and records none of it.
- `apps/cli/test/terminal-session-start.test.ts` answers an oversized start for both providers within their limits, reads the omitted text back from the file, and covers a file that cannot be written.
- `apps/cli/test/terminal-memory-delivery.test.ts` keeps an agent's lessons in a start whose room does not fit, and brings a long rule with the prompt after a Codex start.
- `apps/cli/test/hosted-session-block-launch.test.ts` and `apps/cli/test/hosted-session-block.test.ts` cover the guide in the block, its digest, and the size notice.
- Installed, measured over the first 24 hours of the first release that holds the change, CLI 0.105.12, installed at 2026-12-24T00:37:58Z on the owner's Mac (later builds of that day up to 0.105.18 are included), in the `lervo` repository's Claude sessions: 0 of 652 starts were cut to their first part, against 467 of 1,353 before. The longest answer given whole was 8,928 characters. Of the lessons sent in full at those starts, 1,583 settled as `observed` and 10 as `unknown`; why those 10 did is not known. One of the 652 starts had no delivery record. The UTC day of 2026-12-24 holds 13 cut starts, all before that install. The owner's other repositories were not counted.
