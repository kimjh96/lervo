# ADR-1112: End a provider's own notice with the rule titles alone, and name no rule ID there

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md) (the title lines), [ADR-1046](1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (which prompts end with the rules in full)
Related: [ADR-1075](1075-end-each-batch-of-tool-calls-once-with-the-every-reply-rule-titles.md) (one ending for each batch), [ADR-1101](1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (what a prompt's answer holds), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#the-end-of-each-prompt-and-tool-answer), `pli_efd31cf57d211c01c38256b7`

## Context

Hook text is about a fifth of what an agent's context takes in between two compactions. It was counted by kind from the transcripts of the `lervo` and `axli` workspaces on the owner's Mac, 2026-12-29 from 03:20Z to 12:40Z, when every session ran with the provider's own compaction window: 79 transcripts, 15.9 million tokens of hook text. Tokens are estimated from characters by a fit over 4,601 requests of that day: 0.40 for each ASCII character, 1.56 for each other one, and 0.91 for each character of a hash.

Two parts of it tell the agent nothing it can use.

- **The IDs in the title lines.** A tool answer ends with one line for each rule placed in `every_reply`, `- <rule-id>: <title>`. The 12,181 endings held 88,468 such lines. Their IDs took 2.18 million tokens, 42% of the endings and 13.7% of all hook text. The same rules stand in full, each with its ID, in the turn's prompt answer and in the session block.
- **Whole answers to the provider's own notices.** When a command an agent left running ends, Claude Code tells the agent in a prompt of its own, and its prompt hook runs. 366 of the 839 prompt answers, with 1.10 million of their 2.44 million tokens, answered such a notice: the repository's health, the agent's open work, its repeated breaks, and every rule in full, most of them given minutes before. Nobody wrote the notice. It says what a tool's result would have said.

## Decision

1. **A title line is the title alone**, `- <title>`. The heading says once where the rules themselves are: whole in each prompt, and by ID in `lervo knowledge rules`, the way a subagent has. The rules, their order, and their place right before the agent's next line stay as ADR-0728, ADR-0822, and ADR-1075 decided. A rule without a title still comes in full. The record of a delivery names each rule by ID, as before.
   - **The source stays reachable.** An owner rule asks that every instruction from the repository links to its source, so that a reader can find it. The owner rules live in the Lervo store, not in the repository (ADR-0687). Read widely, the rule is still kept: each prompt brings the rules whole with their IDs, and the heading names the list. A line's title is the list's title, word for word, so a subagent finds its rule there. The product owner decided this on 2026-12-29 (`pli_8c570f98046610c36a2079c6`).
2. **A prompt the provider wrote itself is answered as a tool's result is**, with the titles. The prepared context, the agent's memory, and the sections that wait stay out of the answer.
   - **What is told once is not lost.** A line that waits until an answer held it comes with the next prompt somebody writes. Three lines wait for the session's newest ended turn only: the check of what that turn changed (ADR-0862), the documents it left unlinked (ADR-1088), and how it changed the summary set when its end did not hold it (ADR-0716). The turn a notice opens ends as the newest one, so the notice's answer holds these three. Of the 535 answers to a notice in `lervo` on 2026-12-29, up to the review that counted them, 202 held such a check.
   - **What Lervo says of the ending is true.** When the preparation fails, the answer says whether the rules end it in full or by title (`apps/cli/src/terminal-degraded-context.ts`).
   - **The turn's records stay.** The hook still prepares and records the prompt, since a notice can start a turn whose `Stop` needs both. The record names no workstream, document, or memory as shown. The hook therefore takes as long as before.
   - **A session whose tool hook never ran** still gets the rules its prompts carry, as no tool call will bring them.
3. **The adapter tells such a prompt** (`providerNotice`). Claude's is one that holds `<task-notification>` blocks and nothing else, as Claude Code 2.1.358 passed one to a hook in a run on 2026-12-29. Any words beside a block are somebody's, so the prompt is answered in full. Codex declares none.

The sources are `packages/repository-knowledge/src/knowledge-every-reply-rules.ts`, `packages/adapter-claude/src/knowledge-reading.ts`, `apps/cli/src/terminal-knowledge-reading.ts`, `apps/cli/src/terminal-prompt-answer.ts`, `apps/cli/src/terminal-memory-delivery.ts`, `apps/cli/src/terminal-degraded-context.ts`, and `apps/cli/src/terminal-hook-command.ts`.

## Measurement

**What it saves.** In the runs below an ID took 21 tokens of a line, less than the 25 the fit gives. At 21, the IDs of the period counted were 1.9 million tokens. The notices' answers were 1.0 million more than the titles that take their place, before the lines above, which are a sentence or a few each. Together that is 2.9 of 15.9 million, 18% of the hook text. This is a count of recorded answers. Later requests that read the same text from the cache are not in it.

**Whether titles without IDs still work.** `claude-opus-5-6` reviewed six English files, one call for each message, with an English request. A `PostToolBatch` hook gave the titles of the four rules of this repository, and no prompt carried any rule, so the titles alone had to turn the agent's words into Korean.

| What the hook gave    | Runs | Korean progress lines after a result | Korean reviews | Tokens an ending |
| --------------------- | ---- | ------------------------------------ | -------------- | ---------------- |
| Titles with their IDs | 12   | 53 of 53                             | 12 of 12       | 86 more          |
| Titles alone          | 12   | 53 of 53                             | 12 of 12       | the base         |
| Nothing               | 4    | 0 of 20                              | 0 of 4         |                  |

The runs used the earlier heading, without the command. The tokens are the difference in the last request's input between the two arms' means over runs 2 to 12, divided by the six batches of a run.

Runs without titles stayed in English, so the test can tell the two apart. It covers the language rule only, on a short task. Whether agents, subagents among them, keep the other rules as well as before is counted on the installed build. If they do not, the IDs come back.

## Alternatives not taken

- **Leave the titles out of some tool answers.** ADR-0822 rejected it: a rule works where it stands near the next line.
- **Shorten the ID.** `lervo knowledge rules show` would need to resolve prefixes, for a name that nobody used at that place.
- **Give a notice no answer.** The agent writes a line right after it, as after a tool's result.
- **Bring fewer rules after a compaction.** The 760 texts of rules for files and acts took 1.9 million tokens. Nearly all of them came at a session start, for the files the session was working on, and 5% of them stood in the context already. They are what ADR-1054 brings back on purpose.

## Consequences

- An agent that wants a rule's body in the middle of a turn finds the ID in the prompt answer, in its session block, or in `lervo knowledge rules`. A subagent, which gets the titles only, has the last of these.
- A prompt the launcher answers from the cached base, because the server could not take it, is still answered whole. The launcher does not read the prompt.
- A notice that comes while no turn runs starts one that ends with titles only, until somebody writes.

## Verification

- `packages/repository-knowledge/test/knowledge-every-reply-rules.test.ts`: the title lines, and what the record names.
- `packages/adapter-claude/test/knowledge-reading.test.ts`: which prompts are a notice, with words before, between, and after the blocks.
- `apps/cli/test/terminal-every-reply-rules.test.ts`: a notice, two notices at once, and a notice with words, through the hook command; the check of the last turn, told with a notice and not again; a notice whose preparation failed; the rules of a session whose tool hook never ran; and a line's title beside the list's.
- `apps/cli/test/terminal-prompt-answer.test.ts`: a notice that names an agent's memory recalls none, records no delivery, and leaves a line that waits to the next prompt; and one that holds the three lines of the newest ended turn.
- `apps/cli/test/terminal-every-reply-rules.test.ts` also tells a summary-set change with a notice whose own turn then leaves a newer set.
- **After release and install**, over one day beside the day counted here: hook tokens by kind and the cost of a request, with the scripts of `~/.lervo/audits/juno/pli_efd31cf5/`; the share of Korean progress lines after a tool result, with ADR-0728's bar of 90%; and the turns judged to break an owner rule, with the turns that could not be judged.
