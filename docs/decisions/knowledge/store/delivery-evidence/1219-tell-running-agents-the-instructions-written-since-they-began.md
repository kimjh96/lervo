# ADR-1219: Tell running agents the instructions written since they began

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0919](0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (the sections of a start and the order they are given up in), [ADR-1101](1101-keep-a-prompts-answer-within-what-the-provider-shows-whole.md) (one more section that waits)
Related: [ADR-1022](../../../execution/grounding/1022-name-the-documents-that-govern-a-file-before-it-is-edited.md), [ADR-1167](1167-keep-a-contexts-delivery-marks-until-it-is-emptied.md), [ADR-0634](../../../execution/providers/hooks/0634-remove-the-retrieval-terminal-context-mode.md), `pli_3da6f23b`

## Context

A provider reads `AGENTS.md` once, when a session begins, from the folder it begins in. An agent keeps its session for days and its folder stands on the commit its branch began at. What the base branch says since then reaches it only when it happens to open the document there.

A reading of confirmed breaks of rules that documents had gained (`pli_9f0dfca8`, `pli_21c50b5b`) found:

- Of 18 breaks in `lervo`, 5 broke a rule the agent could have followed. The rule of the other 13 did not fit the work or could not be followed.
- A notice given once would not have helped: in 16 of the 18, the context had been compacted between the moment the rule was written and the break, 5 to 29 times.

Nothing in Lervo tells of such a change. ADR-1022 names the documents of a file at the call that touches it and leaves Markdown out, because a document governs itself. A restored session is told of its work records, not of its instructions.

## Decision

1. **What counts as an instruction.** `AGENTS.md` on the base branch, and the Markdown documents it links or names. No document is named in code. `README.md` and what it links are left out: most of their new text says how things stand.
2. **What is new.** What those documents say now and did not say ten days ago under any of their paths, so that text that only moved is not new. A change of line breaks, emphasis, or link targets changes no words. In a younger repository the first commit is the one compared with.
3. **What is quoted.** All new text of `AGENTS.md`. Of a linked document, each new section by its heading, its first block, and a code block right after it. New text in a section that was already there is only counted, with the `git diff` that shows it, and only when an agent is told in full. `packages/repository-knowledge/src/new-instruction-text.ts` decides this from the texts alone.
4. **Who looks.** The resident, in the pass that refreshes a repository's health (`apps/cli/src/repository-health-prefetch.ts`). It keeps `.lervo/state/new-instructions.json` (`packages/repository-knowledge-runtime/src/new-instruction-record.ts`) and reads documents only when the base branch or the commit of ten days ago moved. A hook reads that one file and never asks Git. The base branch is the local one while it holds commits its remote lacks, as for proposals.
5. **When an agent is told.** In full at each start whose context is empty: a new session, a compaction, a clear. In between, only what came since, once, with the next prompt somebody writes. A section whose new text grew is told whole, so that no sentence comes without the ones beside it. A resumed session keeps its context and is told nothing again. Each sentence has the number of the change that brought it, also when the ones beside it came, left, or grew old, so none is told again because ten days ended for another. The context keeps the highest number it was told, and the number counts only when the answer that carried the text went out. A provider that does not show when a context is emptied, Codex today, is told the quoted texts at every prompt, as it is told the owner rules.
6. **What a start leaves out.** A statement the folder's own `AGENTS.md` already holds, since the provider has just read it there. This compares words, not commits, so it is right for an older commit, another branch, and a cherry-pick.
7. **Withdrawn text.** A sentence that was new and that the documents no longer say is kept as withdrawn for ten days. Two kinds of context hear that it is no longer an instruction. One is a session that was told it and has not heard its end: the session keeps its own highest number when its context is emptied, because the summary may still hold the sentence. The other is a context told nothing yet whose folder's own `AGENTS.md` still says it, since the provider has just read it there; it hears this at each start until the folder catches up. A session that never met the sentence hears nothing.
8. **Two commits, two names.** The notice names the commit the instructions come from and the commit the folder stands on, and says to judge the folder's code and documents by its own. A reviewer of an older commit must not read its code by a rule written later. A file that the text names and the folder lacks is said to be missing there.
9. **Within the answer's limits.** New text and then withdrawn text take at most 2,000 characters together. Of a withdrawn sentence the first 120 characters are quoted, enough to know it by. What does not fit is named by its place. In a start the section is given up after other sessions and before the work list, and it then comes with the next prompt. In a prompt it waits by name, as ADR-1101 says.
10. **Failures are said.** A record that is there and cannot be read is `new_instructions_unreadable`, in the start's list of what it could not bring and at each prompt until it can be read. Each line of that list now begins with its code. A refresh that fails is the failure of the resident's pass. Without a base branch or before the first pass there is no record, and nothing is told.

`apps/cli/src/terminal-new-instructions.ts` puts the notice together. `apps/cli/src/terminal-start-answer.ts` places it in a start.

### Why this is not document text at every prompt

The owner had document bodies taken out of prompts: agents find documents on demand (ADR-0634). This does not bring them back. An agent cannot ask for a rule it does not know exists. What is told is only text that is new, in a context that has not seen it, within a fixed limit, and everything longer is a name and a command.

### Alternatives

- **Once per session.** 16 of the 18 breaks would have come after a compaction took the notice away.
- **Hold the first call until the document was read.** It stops work for rules that mostly do not concern it: 13 of 18 did not fit.
- **Ask agents to merge the base branch.** It changes the code under review and does not reach a running context.
- **Quote every changed section.** In ten days that was 36,969 characters in `lervo` and 34,521 in `axli`, nearly all about how something works.

## States, privacy, and failure meaning

- `.lervo/state/new-instructions.json`, schema 1, owner-only: the branch, the two commits, the newest number, the texts with their path, heading, named files, and sentences with their numbers, the counts of changed sections, and the withdrawn sentences with both of theirs. It holds only words committed to the repository, and it can be rebuilt. A number is the time the change was seen in milliseconds, or one more than the last, so a rebuilt record never gives a number an agent was told before.
- `newInstructionsToldThrough` in a session's knowledge state is absent while the context was told of none. `newInstructionsHeardThrough` is the same for the session, outlives an emptied context, and is used for withdrawn text only.
- `new_instructions_unreadable` means that what is new is unknown, never that nothing is.

## Consequences

- **What it costs.** On 2027-01-01 the ten days held 6 quoted texts of 1,636 characters and 22 counted sections in `lervo`, and none and 19 in `axli`. In the 11 days counted, new quoted text came on 4 days in `lervo` (220, 199, 72, and 1,437 characters) and on 1 in `axli`. `lervo` had 216 compactions and 3 new starts on 2026-12-31, so this is about 110,000 tokens written in a day, before the folder's own text is left out. Later requests read them again from the cache; that part is not counted. Replayed every four hours over 24 days, `lervo` had 11 new texts (4,373 characters) and 4 withdrawn sentences (399 characters as quoted), `axli` 25 and none, and no text came twice.
- Starts were long already: over the two days before, `lervo` p50 6,289 and p90 8,423 characters, `axli` p50 7,311 and p90 8,251, of 9,000. At the longest ones the text waits for the next prompt.
- **Limits.** A turn that runs for hours hears of a new rule at its next compaction or the next prompt. A subagent is not told. A document that `AGENTS.md` neither links nor names is not seen, as `axli`'s conventions are not. A rule that does not fit the work is told all the same; fitting it is the work of the document. An instruction older than ten days that is withdrawn is not told as such: in the last ten days that was 4 sentences of `AGENTS.md` in `lervo` and none in `axli`, and what replaced one is told as new. A provider whose contexts are always new, Codex today, is told once that a sentence it heard is withdrawn, and may lose that with its context.
- Whether fewer rules are broken is not known. The sample is small: 5 breaks that could have been avoided, of which this reaches those whose agent had not read the rule since its last compaction.

## Verification

- `packages/repository-knowledge/test/new-instruction-text.test.ts`: what is new, what is quoted, and what is only counted.
- `packages/repository-knowledge-runtime/test/new-instruction-record.test.ts`: the record in a real repository, its numbers, also when a sentence grows old or moves, withdrawn text, a damaged record, and that nothing is read or written while neither commit moved.
- `apps/cli/test/terminal-new-instructions.test.ts`: with the real hooks, a folder on an older commit is told with the next prompt and again after a compaction; withdrawn text after a compaction, after its section grew, in the folder's own file, and when there is much of it; a missing file, two commits, no room, and a record that cannot be read.
- `apps/cli/test/repository-health-new-instructions.test.ts`: the resident's pass writes the record and gives back its failure.
- After a release holds this, for one whole day: the tokens of these notices at starts and prompts, how many starts had no room, and how many of the day's breaks of a rule written in the ten days before came from an agent that had been told it. Not measured yet.
