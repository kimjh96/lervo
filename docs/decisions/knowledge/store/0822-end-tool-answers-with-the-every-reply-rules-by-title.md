# ADR-0822: End tool answers with the every-reply rules by title

Status: `accepted`
Decision date: 2026-12-17
Amends: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (what ends a tool answer), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md#the-end-of-each-prompt-and-tool-answer)
Amended by: [ADR-1075](delivery-evidence/1075-end-each-batch-of-tool-calls-once-with-the-every-reply-rule-titles.md) (calls made together end once), [ADR-1112](delivery-evidence/1112-end-a-providers-own-notice-with-the-rule-titles-alone-and-name-no-rule-id-there.md) (a title line without its rule's ID)
Related: [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md)

## Context

[ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) ends every prompt answer and every covered tool answer with each rule placed in `every_reply`, in full. It sized that ending at 157 characters, the language rule alone. On 2026-12-17 three rules were placed, and the ending was 1,099 characters on each tool call.

Claude Code keeps a pre-tool answer twice in the transcript: once as the added context, and once in the hook's recorded output. Agent transcripts grow without a bound until ADR-0821 (pull request #1727) ships. In Juno's 624 MB session (`a9866d9d`, 17,612 tool calls from 2026-11-29 to 2026-12-17), Lervo's hook context was 16.6% of the bytes. The every-reply ending was the largest repeated part: 11.4 MB of added context, written again in the recorded output.

The same rules already reach a session in full in three other places:

- the session block in a hosted launch's system prompt (ADR-0728);
- the set of rules for every action at session start and after compaction (ADR-0719);
- the ending of each prompt answer.

A tool answer repeated the same text that the prompt answer of the same turn had carried. [ADR-0744](0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) also found English progress lines written right after English tool answers, Lervo's own rule text among them.

## Decision

- **A prompt answer** still ends with each placed rule in full, under `Owner rules for every reply, in full:`.
- **A tool answer** ends with each placed rule by ID and title, one line each, under `Owner rules for every reply, by title; each prompt carries them in full:`. A tool answer is the knowledge handler's answer, a deny included, and the second `PreToolUse` group's answer.
- **The ending stays last.** The ending still follows all other Lervo context, so it still sits just before the agent's next line. Only its form changes.
- **A rule with no title line** comes in full in either form. No rule is ever reduced to its ID.
- **The form is a named value.** `EveryReplyEndingForm` (`full` or `titles`) is in `packages/repository-knowledge`. The prompt hook asks for `full`, and both tool handlers ask for `titles`.
- **Size rules are unchanged.** Nothing is cut or left out because of its size. `every_reply_rules_large` still measures the full ending, which every prompt answer carries.

### Why this keeps what ADR-0728 and ADR-0729 rely on

- **Placement.** ADR-0728's replay showed that a rule placed near the reply changes the reply's language. Each tool answer still ends with every placed rule, after all other context.
- **The language rule.** Its title, "Conversation language is Korean without exception", states its whole obligation. Its body repeats it.
- **Full text.** Every placed rule still arrives in full at each prompt, at session start, and after compaction. A hosted launch also carries it in the system prompt of every request.
- **ADR-0729's delivery is a separate path.** A narrowed rule still comes whole at the reads, writes, and actions it governs. Its denials work as before.

## Measurement

Measured on 2026-12-17 by replaying stored transcripts. Each recorded pre-tool answer that held the ending had it rewritten in the title form. The replay rewrote both places Claude Code stores the answer: the added context and the hook's recorded output. The table shows PreToolUse hook bytes per 1,000 tool calls, before and after the rewrite. It counts every PreToolUse hook record, not only Lervo's.

| Transcript                                  | Tool calls | Before      | After       | Cut   | Ending before | Ending after |
| ------------------------------------------- | ---------- | ----------- | ----------- | ----- | ------------- | ------------ |
| Juno `a9866d9d`, 660 MB                     | 17,612     | 5,017,122 B | 3,922,516 B | 21.8% | 1,194 chars   | 399 chars    |
| Eren `f2d185eb`, 2,393 MB                   | 34,762     | 7,392,667 B | 5,507,757 B | 25.5% | 1,598 chars   | 489 chars    |
| Kian `ae1ce828` (another project), 3,415 MB | 49,126     | 5,799,586 B | 5,045,883 B | 13.0% | 814 chars     | 408 chars    |

- **The named share.** For each tool answer that carries the three rules in force on 2026-12-17, the ending shrinks from 1,099 to 357 characters, a 67.5% cut. Prompt answers are unchanged.
- **Ending columns.** They average every ending a transcript holds, so they include rule sets in force before 2026-12-17.
- **Limits.** These numbers replay stored answers. They are not taken from the installed product. The rest of each pre-tool record is unchanged by this decision: Claude Code's own fields, the hosted `--claim` hook's record, and the knowledge context.

## Rejected alternatives

- **Send the full ending on every Nth tool call.** The rule would be missing from the end of most tool answers, which is the placement ADR-0728 relies on.
- **Drop the tool ending when the session block holds the rules.** The replay showed that the system prompt alone does not change progress lines.
- **Shorten the ending above a size.** That is the cap the product owner ruled out in ADR-0728. The form here depends on the kind of answer, not on its size.

## Consequences

- **Transcript growth.** With the three rules in force on 2026-12-17, each covered tool call adds 742 fewer characters to the added context, and about as many fewer to the recorded output.
- **Rule bodies.** An agent that needs a rule's body in the middle of a turn finds it in the turn's prompt answer, in the session block, or with `lervo knowledge rules show <rule-id>`.

## Verification

- `packages/repository-knowledge/test/knowledge-every-reply-rules.test.ts`:
  - `full` carries each placed rule's block.
  - `titles` carries one ID-and-title line for each placed rule.
  - A rule with no title line comes in full.
  - No placed rule means no ending.
- `apps/cli/test/terminal-every-reply-rules.test.ts`:
  - The knowledge handler's answer for `Read` and `Bash` ends with the titles and holds no rule body. So does a deny.
  - The second group's answer for `WebFetch` and an `mcp__` tool is the titles alone.
  - The prompt answer still ends with the rules in full.
- **After release and install.**
  - Repeat the measurement above on transcripts written by the installed build: PreToolUse hook bytes per 1,000 tool calls, beside the replayed figures.
  - Run ADR-0728's language scan on lines written right after a tool result. Use the same bar: 90% Korean or more in each group of at least 30 lines.
  - If lines after a tool result fall below the bar, tool answers carry the full ending again before any other change is tried.
