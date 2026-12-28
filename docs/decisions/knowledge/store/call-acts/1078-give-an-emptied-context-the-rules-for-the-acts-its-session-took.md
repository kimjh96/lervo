# ADR-1078: Give an emptied context the rules for the acts its session took

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0970](0970-print-the-rules-for-written-files-at-the-start-that-emptied-them.md) (which rules a start prints after the set, and how groups share a part)
Amends: [ADR-1054](1054-give-an-emptied-context-the-rules-for-the-files-the-session-last-wrote.md) (what a session remembers for its next emptied context)
Amends: [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (A read brings only rules that name no action: the start after an emptied context also prints the rules for the kinds of act the session took)
Related: [ADR-0729](../0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [ADR-0823](../0823-fill-a-denied-calls-answer-with-the-rules-it-selects.md), [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)

## Context

An action such as a commit is denied while the context lacks a rule for it, and the denial carries the rule (ADR-0729). The agent then sends the whole call again. A compaction empties the context and with it the delivered set, so a session that commits, assigns, and pushes all day is denied again for the same rules after each compaction.

In this host's Claude transcripts, 2,368 of the 2,527 rules in denials after a compaction on 2026-12-28 had already reached the same session before it. None had already reached the same context, so the delivered set was right. What was missing was a way to bring the rules back before the act.

Whether these repeated denials changed what the agent did was counted over 2,162 of them on 2026-12-27 and 2026-12-28, by the next eight calls:

| What followed the denial                                                | Denials   |
| ----------------------------------------------------------------------- | --------- |
| The same call                                                           | 962 (44%) |
| The same call with only its duties, acknowledgement, or spacing changed | 263 (12%) |
| The same call with other words                                          | 716 (33%) |
| Not sent again within eight calls                                       | 221 (10%) |

Of 40 reworded calls read by hand, at most two could owe the change to a rule. Of 22 calls not sent again, none was clearly dropped for one. That is a sample, not proof that no denial prevents a violation, so the rules must still arrive before the act.

A replay of the transcripts of 2026-12-28 (19 files, 40,625 calls, 475 contexts that began with a compaction) compared where the rules for earlier acts could come back. "Hosted" is a session Lervo starts, whose rules for every action are in its system prompt (ADR-0728), which leaves the start's parts free:

| Arm                                                 | Denials, own terminal | Denials, hosted | Written files' rules that come later than today | Unused characters per context, hosted |
| --------------------------------------------------- | --------------------- | --------------- | ----------------------------------------------- | ------------------------------------- |
| As before                                           | 411                   | 406             | 0                                               | 0                                     |
| Acts after the written files, in parts of their own | 410                   | 118             | 0                                               | 622                                   |
| **Acts after the written files, sharing parts**     | **123**               | **41**          | **0**                                           | **734**                               |
| Acts before the written files, sharing parts        | 43                    | 41              | 213 in a terminal, 0 hosted                     | 1,317                                 |
| Start, then the next tool calls as context          | 65                    | 42              | 0                                               | 734                                   |

## Decision

A session remembers the kinds of action it took or tried, as `actionsTaken` in its host-private state. When the provider empties the context, the start's part handlers print the rules for those kinds after the rules for the written files.

- **Only the start brings them.** Bringing the rest with the next tool call was rejected. A provider can run a read and a commit from one response. The rule given with the read would count as received, and the commit would run before the agent read it. The replay met this once. What no part printed is therefore not received, and the act is denied for it as before.
- **The denial stays the backstop.** Nothing about a write or an action changes at the call. A rule for either still arrives before it runs.
- **Written files come first.** A shell command that may write is not held for its rules (ADR-0860), so the start is their only place before that write. An act has the denial.
- **Groups share a part.** Each group is led by its own line where it starts and where it goes on in another part. In parts of their own, the acts would find no part left in most terminal starts.
- **Kinds, for the whole session.** The kinds are the fixed set of ADR-0729 without `edit`, so the list cannot grow with use and needs no window. No command text is kept.
- **A provider that shows no emptying remembers nothing**, as in ADR-1054.

Showing the rules beside the act instead of denying it was not taken. `PreToolUse` context reaches the model after the tool ran, too late for a commit, a push, or a message to another agent. Exempting reads would change nothing, because no read is denied for a narrowed rule.

## Consequences

- The replay predicts 41 denials in place of 406 for hosted sessions and 123 in place of 411 in a terminal. It uses that day's rules, and it does not model the commit's look at changed files, subagents, or a hook that misses its deadline. It is not a measurement of an installed build. After a release, one day of transcripts counts denials after a compaction per context, and rules that arrived before their act, by the same script.
- A start carries about 1,137 more characters per emptied context on average, of which 734 belong to acts that context never takes.
- A start in a session that took an action opens the knowledge store in each part handler, as ADR-0970 measured for one that wrote. A session that did neither opens nothing.
- A subagent's start runs no part handler (ADR-0941), so its acts after a compaction are denied as before.
- A state written by an older CLI has no `actionsTaken`; its session gains a kind at its next such act. An older CLI drops the field, and its acts are denied as before.

## Verification

- `apps/cli/test/actions-taken-at-start.test.ts`: after a compaction, in the same turn and after a prompt, the start prints the commit rule and the next commit runs at once. With no part printed, or only the part before, a read brings nothing, and the commit is held until its rule arrives. A push the session never took and a file write are still held first. Rules past the last part hold the act, and only those. The acts follow the written files' rules in the same part.
- `apps/cli/test/written-rules-at-start.test.ts`: groups share a part, each led by its line, and each part's evidence names only the rules it printed.
- `apps/cli/test/knowledge-codex-delivery.test.ts`: a provider reset at each prompt remembers no action.
