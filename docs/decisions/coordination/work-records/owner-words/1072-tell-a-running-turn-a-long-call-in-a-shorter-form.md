# ADR-1072: Tell a running turn a long call in a shorter form

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0882](../0882-carry-the-owners-words-with-handed-work.md) (a running turn may be shown a call without the owner's words, and is shown the words of one message once), [work that reaches its agent](../../../../specifications/knowledge/work-records/reach.md), [work commands](../../../../specifications/knowledge/work-records/commands.md) (`list <item-id>`)
Related: [ADR-0700](../0700-call-agents-only-when-work-changes.md), [ADR-1005](../call-words/1005-start-a-called-agent-with-the-words-of-the-change-that-calls-it.md), pli_c4d9db32ae3df36d4f245c2e, pli_88758379

## Context

A call that comes while its agent's turn runs is told at the turn's next tool call. The answer to a tool call holds 9,000 characters for Claude and 4,000 for Codex. A call was told only when its whole text fit; any other waited, without a word, until the turn ended.

ADR-0882 then put the owner's words into each call: up to 2,000 characters a message, 8,000 for each origin, and three origins. The words alone can fill the answer. On 2026-12-28 at 12:08Z the offers of the running turns on the owner's Mac held 115 calls. Of the 24 over 9,000 characters none had been told, after up to 331 minutes. Of the 91 others 86 had been told. One agent worked on for hours without knowing that its pull request was approved.

Two more faults stood beside it. A turn that got several results from one message of the owner's was shown the same words with each. A session keeps at most 32 offers; one refused for that was logged as `offered`, and told offers kept their places until the turn ended.

## Decision

**A running turn learns of every call at once, in the fullest form that fits its tool call. What the form leaves out is named, with the command that reads the whole. A form without what was written for the agent is only a notice.**

1. The forms, the fullest first:
   - the call as it starts a turn, but for the owner's words this turn was shown already;
   - the call without any of the owner's words;
   - the call in brief: who sent it, the record, what it asks, and each result with its worker, verdict, and commit.
2. In the place of the owner's words stands a line with their records, the message's number, and whether they do not fit or were shown before. Notes that Lervo does not know or could not read a message's words stay.
3. `lervo work list <item-id>` shows the whole text of a call the caller's running turn was told in a shorter form or given notice of, or, since pli_7c7f2b7e, was offered and not told yet. It is kept until the turn ends, then refused as `work_call_not_kept`.
4. The first two forms tell the call: they hold all that was written for the agent and every result. The brief form is a notice. The call is told once the session reads the whole with that command, and a turn that ends before is called again after it, with all of it. A call of which not even the brief form fits stays offered.
5. Notice is not given at once when the call would fit an answer with nothing else in it. Such a call waits up to a minute for a tool call with room to tell it.
6. Only offers the turn knows nothing of count toward the 32. An offer that finds no place is logged as `offer=full` and is offered again at the next look.
7. A call that starts a turn carries its whole text, as before.

## Rejected alternatives

- **Raise the limit.** The provider sets it: past it, Claude shows the agent a preview of 2,000 characters.
- **Cut the text at the limit.** The results stand last, so the cut takes what the call is about.
- **Leave the owner's words out of every call.** ADR-0882 added them because work lost its purpose on the way. They stay wherever they fit.
- **Tell a call in parts over several tool calls.** A turn may make no other tool call, and a part read alone can say the opposite of the whole.
- **Count a call told in brief as told.** The turn's end then closes a result, or marks new work as left undone, that nobody read, and the text is gone. Nari reproduced both on #2823.

## Consequences

- An agent can act on a brief form without reading the rest, though it says to read the whole first. The call then comes again after the turn.
- Lervo knows that the command answered, not that the agent understood the text. A subagent's `list` counts too, as it runs in the same session.
- A brief form grows with the number of results, about 180 characters each. With some tens of results under one record it can still wait for the end of the turn.
- The whole text of a call told in a shorter form stays in the private offers file until the turn ends. When that file nears its 2 MiB, the oldest told texts leave first, and the command says so.
- After a compaction the turn may no longer hold words it was shown before. The line names the command.

## Verification

- `apps/cli/test/work-call-forms.test.ts`: the three forms, what each names as left out, and an offer of an older core.
- `apps/cli/test/terminal-work-change.test.ts`: the real hook tells a call that the owner's words make longer than Claude's limit at the next tool call, gives notice of one whose own message is too long, waits a minute for room, also when only the other lines of that answer took it, and shows the words of one message once a turn.
- `apps/cli/test/work-turn-offers.test.ts`: offers the turn knows nothing of alone count, a full session says so, the file keeps its bound without losing an untold call, also after a notice, the turn's end waits for a write that holds the file, and a call given notice of is told once it was read whole.
- `apps/cli/test/work-room.test.ts`: the core marks where the owner's words stand, and logs `full` and then `offered`. A result and new work the turn was only given notice of come again whole after it, and a result read whole does not.
- `apps/cli/test/work-command.test.ts`: `list <item-id>` shows the text to the session that was told it, and refuses any other.
- The calls waiting on the owner's Mac at 12:32Z, read and not changed: without the owner's words, the 24 of 133 over 9,000 characters have 664 to 2,407 characters, so all 24 fit Claude's and Codex's limits.
- Not measured yet: the installed product. For two days after the release, the time from a result to its telling is counted against the two days before 2026-12-28T12:00Z: 623 of 786 results told while a turn ran, at the median after 1.4 minutes, at p90 after 39.4, 80 after more than 30.
