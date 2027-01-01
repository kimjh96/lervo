# ADR-1101: Keep a prompt's answer within what the provider shows whole

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (the room a prompt has for rules not yet received, and that it always holds one whole rule), [ADR-0956](../../../coordination/work-records/left-programs/0956-end-a-command-that-takes-half-of-the-computers-memory.md) (a prompt without room names the note on an ended command and brings it later), [ADR-1046](1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (a cached base beside long rules may hold less than its 4,096 bytes)
Amended by: [ADR-1219](1219-tell-running-agents-the-instructions-written-since-they-began.md) (one more section that waits)
Related: [ADR-0919](0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (the same bound for a session start), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#the-end-of-each-prompt-and-tool-answer), `pli_b00bf7c4a33a98d3d5881f9e`

## Context

Claude Code gives a hook's answer to the model whole up to a limit. A longer answer goes to a file, and the model sees its first 2 KB. The prompt hook bounded each of its sections and not the answer they make. The rules for every reply end that answer, so they are the first thing lost.

- **Where the limit is.** Of 131,586 hook answers in the transcripts of conversation workspaces on the owner's Mac, files changed in the last three days and entries from 2026-12-18 to 2026-12-29, the longest shown whole had 9,998 characters and the shortest moved to a file 10,003. Characters count, not bytes: one of 16,149 bytes was shown whole.
- **How often.** From 2026-12-28T06:30Z to 2026-12-29T06:30Z, 1 prompt answer was moved, with 10,083 characters. Of the 1,945 shown whole since 2026-12-28T06:30Z, 6 passed 9,000 characters and 2 passed 9,500.
- **Why it will grow.** The rules for every reply took about 4,700 characters in the `axli` repository, and the prepared context may take 4,096 bytes. That leaves about 1,200 characters for everything else, and a prompt's memory alone may take 1,500.

## Decision

1. **The adapter says how long an answer the provider shows whole** (`wholeAnswerCharacters`): 9,998 for Claude. Codex's limit is a setting Lervo does not read, so its value is null and nothing is bounded for it, as before. `contextCharacterLimit` stays Lervo's own lower bound for the other hooks.
2. **The rules for every reply are never cut or left out.** Everything else makes room for them, in this order:
   1. Sections that come again until they were shown wait: proposals for documents, then why Lervo ended a command, then messages held before work records, then instructions written since the session began (ADR-1219).
   2. The prepared context is cut at its end, with its own marker. The turn's record then names no workstream as delivered.
3. **What is left out is named.** One line gives the limit and each section, and the command that shows it where there is one. A waiting section is settled only when the answer held it. When the rules leave no room for this line, it goes before they do, and after it the notice of a fresh clone.
4. **What is recorded as delivered fits.** Rules and memory record their delivery before the answer is put together. Each asks for its room when it chooses, less the longest notice. An entry without room is not recorded, so a later prompt or call can bring it. Memory is chosen after the rules the prompt carries, and the session's marks are read again then, so neither forgets what the other delivered.
   - **The session is marked as the answer goes out**, not when the text is chosen (`apps/cli/src/terminal-prompt-shown.ts`). An answer past its deadline, one that failed, and one whose hook had ended reach nobody, and a mark written before that kept their rules and memory from ever coming again. The delivery record in the store is still written when the text is chosen, so it can name a text that no answer showed; the observer settles that from the transcript. The rules a session start printed or its launch carried are marked at once, whatever comes of the answer: the context holds them already, and the start's evidence is read only once.
5. **The rules for every reply are settled once.** What is chosen beside them and the answer itself use the same read. A read that comes late is waited for as before: from when the prepared context is ready, for at most 1.5 seconds. What was chosen without knowing their length had passed the limit: 5,900 characters read one second late made an answer of 13,048.
6. **Rules a prompt carries itself wait for the prepared context; memory does only when it must.** A prompt carries rules only until the session's first tool hook. Memory waits when the longest prepared context would leave it less than its 1,500 characters.
7. **A failed prompt's answer** passes the same bound, and so does **the cached base** (added 2026-12-31, `pli_3c89bf40`). The base is stored for one provider's hook, so the server bounds it for that provider when it writes it, and the launcher prints it as it is. The base keeps its cap of 4,096 bytes; beside rules that leave less, it is cut at its end with the marker of the prepared context.

The sources are `apps/cli/src/prompt-answer-sections.ts`, `apps/cli/src/terminal-prompt-answer.ts`, `apps/cli/src/terminal-prompt-hook.ts`, `apps/cli/src/terminal-hook-command.ts`, and `apps/cli/src/terminal-cached-base.ts`.

## Alternatives not taken

- **Bound the answer by `contextCharacterLimit`.** At 9,000 characters it would leave memory out of answers that arrive whole today. For Codex, 4,000 characters would leave no room for any memory.
- **Give each section a smaller fixed share.** Most answers have room for all, and would lose text for the few that do not.
- **Shorten the rules for every reply.** They are the owner's words.

## Consequences

- Rules for every reply that are themselves longer than the limit still move the answer to a file. `every_reply_rules_large` reports them from 1,000 characters.
- Before 2026-12-31 the cached base was not bounded. It passed the limit without a word when the rules took more than about 5,900 characters.
- A section can wait for as long as the rules and the prepared context leave it no room. Each answer names it.
- Where memory waits for the prepared context or for rules read late, its choice no longer runs beside the preparation, and the prompt's answer comes later by the time the choice takes. How long that is on an installed build is not measured.

## Verification

- `apps/cli/test/prompt-answer-sections.test.ts`: an exact fit, the order of giving way, the names, the cut of the prepared context by characters, the names that go before the rules do, and room that holds beside the longest notice.
- `apps/cli/test/terminal-prompt-marks.test.ts`: the rules and the memory of an answer that failed, came past its deadline, or had no hook waiting come again, once; those of an answer that went out do not. The same holds for a prompt run as the context server runs it. Two prompts of one session at once keep both marks.
- `apps/cli/test/terminal-prompt-carried-rules.test.ts`: rules the session start printed come again neither at the next prompt nor at the first tool call, also when the first prompt's hook had ended. A rule of the launch that no longer applies is told in full until an answer that says so goes out.
- `apps/cli/test/terminal-prompt-answer.test.ts`: from a real checkout, memory chosen for the room left and the rest brought later, rules read late beside memory and beside rules the prompt carries, both marked as delivered once, an ended command that waits and is told once, and Codex unbounded.
- `apps/cli/test/terminal-cached-base.test.ts`: a stored base of 4,096 characters is whole beside rules of 5,900; beside 5,901, 6,500, and 9,000 it is cut, and the answer stays within the limit and ends with the rules whole; rules that fill the answer stand alone, and Codex stays unbounded.
- **Not measured yet:** an installed build. `~/.lervo/audits/juno/pli_79910f06/` counts moved answers per day the same way.
