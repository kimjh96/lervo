# ADR-1075: End each batch of tool calls once with the every-reply rule titles

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md) (where the titles go for calls made together), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (what a call's record names), [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (which tool answers end with the rules, where the provider runs a hook after a batch)
Amended by: [ADR-1099](1099-give-a-hosted-session-the-handlers-its-worktrees-settings-lack.md) (a hosted session brings the batch handler its worktree's settings lack)
Related: [ADR-1046](1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (prompt answers, unchanged), pli_e80f12af

## Context

ADR-0822 ends every tool answer with the title of each rule placed in `every_reply`. An agent often makes several calls in one message, a batch. Claude Code then runs one `PreToolUse` hook for each call and puts what they add into one text after all the results. The same titles stand in that text once per call, and only the last copy is next to what the agent writes.

On the owner's Mac, from 2026-12-28T03:20Z to 14:22Z, hosted Claude sessions of all projects made 17,681 such calls in 11,171 batches, 4,874 of them with two or more calls. The titles took 5.33 million tokens.

A `PreToolUse` hook cannot fix this by itself. It runs before its later siblings are known, so it cannot tell whether it is the last. Leaving the titles out of a later call would keep them once, but not last: other context would follow them.

Claude Code 2.1.358 also runs a `PostToolBatch` hook, once after all calls of a message have ended. Runs on 2026-12-28 showed what it adds stand after everything the calls' own hooks added. They covered batches of one, two, and three calls, a batch with one refused call, a batch whose calls were all refused, one with a failed call, and a subagent's own batch.

## Decision

**Where the provider runs a hook after a batch, that hook gives the titles once for the whole batch, and the calls' own answers leave them out.** The text, the rules in it, and its place right before the agent's next line stay as ADR-0728 and ADR-0822 decided.

- **The handler.** Claude's settings get a `PostToolBatch` group that runs `--every-reply`. It prints the titles for the directory the session works in when the batch ends, every time it runs.
- **A call leaves its titles out only when two things hold.** Otherwise it keeps them:
  - **The settings register the batch handler.** The commands of the pre-tool handlers in the same settings set the variable `LERVO_HOOK_BATCH_END=1`. A checkout can go back to a commit with older settings while a session runs. Its pre-tool commands then lack the variable, and each call ends with the titles again.
  - **The provider was seen to run it.** A provider version without the event ignores it in silence. The batch handler therefore leaves a mark for the session at its first run, and calls leave their titles out from the next batch on. The first batch has them on each call and once more at its end. A resumed session may run in another version, so its start removes the mark.
- **A variable, not an option.** The host can go back to an earlier CLI while a repository keeps the newer settings. CLI 0.108.1 refuses an option it does not know and then gives a call nothing: no titles, no scoped rules, no lessons. It ignores a variable, so each call ends with the titles as that release does. The launcher hands every `LERVO_HOOK_` variable to the context server, as it does `GIT_` ones, so it names none of them.
- **Going back is slower until the settings go back too.** The context server of 0.108.1 declines a request with a session variable it does not know, so each call's hook runs in its own process. Against the running 0.108.1 server, 20 calls each on 2026-12-28, the knowledge handler took 349 ms at the median and 426 ms at the 95th percentile with the variable, and 71 and 86 ms without it. The every-reply handler took 239 and 269 ms, and 53 and 63 ms without it. That is over the 200 ms target. All 80 answers had the titles. `lervo upgrade` with the earlier CLI writes that release's settings again, without the variable.
- **A refused call** keeps its reason and leaves the titles to its batch, as any other call does.
- **Codex** declares no such hook (`KnowledgeDeliveryReading.batchAnswer` is absent), so its calls keep their titles. So does a hosted session whose merged settings predate the group.
- **The record.** A call's delivery record still names the titles, as what ends its batch. As before, it says what Lervo chose to give, and not that the model saw it.
- **The mark** is an empty private file in `batch-hook-seen` in the user state directory, named by the digest of the provider and its session. It does not depend on the working directory, which a call may change inside a batch. A batch renews a mark older than an hour, and past 512 marks the ones unused the longest go until 384 are left. When the mark cannot be kept, the hook says so with the error code on standard error, which the transcript keeps, and still prints the titles.
- **A batch can still end without titles** when its calls left them out and the batch handler then fails or runs out of time. One such failure costs the whole batch, where a failed call hook costs one call. The next prompt and the next batch bring the titles again. On 2026-12-28 the installed call hooks left 140 of 18,341 calls (0.8%) without titles, and 6 of 5,185 batches of two or more calls had none at all. A mark that goes between a call and its batch's end takes nothing away, since the handler prints without it.

A batch's hook input holds every result of its calls. No handler reads them, so the launcher drops them before it asks the context server, and their size never refuses the input.

## Measurement

| Measure                                                    | Before                | After               |
| ---------------------------------------------------------- | --------------------- | ------------------- |
| Title tokens, the 11,171 batches above                     | 5.33 million          | 3.49 million (−35%) |
| Korean progress lines after a tool result, 16 runs         | 70 of 70              | 54 of 54            |
| Titles in those runs, 384 calls in 128 batches in each arm | 384                   | 128                 |
| Hook processes for a batch of _n_ calls                    | _n_, before the calls | _n_, and one after  |

- **Tokens** are a recount of recorded answers. The first batch of each of 153 starts and resumes keeps one copy per call and gets one more at its end, as the code does. Later requests that read the titles from the cache again are not counted.
- **Progress lines** are lines in a message that also calls a tool. Both arms ran the same English review task on `claude-opus-5-6`, with English results and other English context, and differed only in where the titles stood. The bar is ADR-0728's: 90% in a group of at least 30 lines.
- **The built CLI** ran in one real session of four batches: the first had its titles on each call and at its end, and each of the other three ended with them once.
- **The installed 0.108.1** ran with the new pre-tool commands: both gave the titles, and the knowledge handler's answer to the same read was the same 393 characters with and without the variable. With an option in its place, both gave nothing. It refuses the batch event with an error line and exit code 0.
- **Time.** An agent now waits for one more hook after each batch. The installed `--every-reply` handler does the same work before a call, and Claude Code waited 78 ms for it at the median and 174 ms at the 95th percentile (212 calls that day). That is within the 200 ms target for a hook, but it adds to the calls' own hooks. A batch of one call, 6,297 of the 11,171, gets this hook and saves nothing.

Limits: the language runs used stand-in hooks that print the installed text, on one short task. A second set by the reviewer started from an English history, 6 runs for each arm. Text in Korean was 0 of 26 without titles, 6 of 12 with titles per call, and 6 of 12 with titles per batch. The two arms with titles wrote no progress lines there, so progress lines after an English history are unknown. The batch hook itself was not measured on an installed release.

## Installed days

Counted from the recorded context of hosted Claude sessions, for each batch after the first one in which the batch hook ran:

| UTC day                         | Batches | One set of titles | None | Two or more |
| ------------------------------- | ------- | ----------------- | ---- | ----------- |
| 2026-12-29, the first whole day | 8,156   | 8,112             | 27   | 17          |
| 2026-12-30, to 12:20Z           | 7,671   | 7,661             | 6    | 4           |

- **54 of 15,827 batches (0.34%) did not have exactly one set.** Most came within minutes of a worktree moving to a commit with other settings, where the batch hook is missing or registered twice. About 10 without titles had no such move, and their cause is unknown.
- **Language.** Of the lines after a tool result in this project, 2,468 of 2,478 (99.6%) and 1,210 of 1,212 (99.8%) were Korean, above the bar of 90%. The other large project, axli, had 33 of 3,750 on 12-29. It is not held to the bar: a rule of its owner (`rule_80c6b0f068ec37bb1b2a981f`) allows English between steps there.
- **Time.** The `batch` kind ran 10,029 times on 12-29, 50 to 60 ms at the median and 300 to 350 ms at the 95th percentile, over the 200 ms target. The hook's own work took 40 to 50 ms at the 95th percentile, and the time before it reached the server 260 to 270 ms. Tool hooks took 500 to 550 ms that day.
- **What that cost means here.** Titles on each call again would save this one hook for each batch, and cost about 165 title tokens more for each (1.84 million over the 11,171 batches above). The titles stay at the end of the batch: they keep the language, and at the median the hook costs less than a tenth of a second. The slow end is the start of the process on a busy Mac, which every hook pays and `pli_a7d838000bf81693712ef7fd` follows. If batches are still over 200 ms at the 95th percentile when that work ends, this choice is weighed again.
- **Not counted: more than was counted.** 11,550 batches on 12-29 and 4,786 on 12-30 came before the first batch hook of their session's start or resume was seen, among them all batches of the 22 worktrees whose settings lacked the hook on 12-29 (ADR-1099). A call keeps its own titles there, so most have one set or more. 212 of those on 12-30 had none, and at least 229 of those on 12-29, counted again from the transcripts that were left. Why is not known.

## Rejected alternatives

- **Tell the handlers with an option, after a release that knows it.** Any CLI from before that release would still refuse the settings.
- **Leave the titles out of a call when an earlier call of the message had them.** It saves 0.73 million tokens where the later answer holds nothing else. Elsewhere the titles would no longer be last.
- **Turn on by provider version.** It needs a list of versions, and the settings file is shared by hosts with different ones. The mark reads what the provider did.
- **Rely on the mark alone.** A session whose checkout goes back to older settings would lose the titles until its next start.
- **Drop the second `PreToolUse` group.** A provider without the event would lose the titles for those tools, and nothing would tell.

## Verification

- `apps/cli/test/terminal-batch-ending.test.ts`: the first and later batches, another directory, settings without the batch handler, a resume, a mark that goes inside a batch, another session, Codex, a mark that cannot be written, the record, and which marks go first.
- `packages/repository-knowledge/test/terminal-integration.test.ts`: the merged settings of Claude and Codex, and that the pre-tool commands pass only options 0.108.1 knows.
- `apps/cli/test/terminal-hook-launcher-socket.test.ts` and `apps/cli/test/terminal-hook-input.test.ts`: a batch whose results pass the input bound, and the variable of a call's command.
- **After release and install**, over the first whole UTC day:
  - Count titles for each batch from the second one on. More than one, or none, in a batch of a session whose settings register the handler is a defect.
  - Run ADR-0728's language scan on lines after a tool result. Below 90% in a group of at least 30 lines, the calls carry their titles again before anything else is tried.
  - Report the `batch` kind of `lervo terminal hook-times`. Above 200 ms at the 95th percentile, the cost goes back to this decision.
