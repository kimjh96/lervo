# ADR-1075: End each batch of tool calls once with the every-reply rule titles

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md) (where the titles go for calls made together), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (what a call's record names)
Related: [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (why the rules sit right before the next line), [ADR-1046](1046-end-every-prompt-answer-with-the-owner-rules-for-every-reply.md) (prompt answers, unchanged), pli_e80f12af

## Context

ADR-0822 ends every tool answer with the title of each rule placed in `every_reply`. An agent often makes several calls in one message, a batch. Claude Code then runs one `PreToolUse` hook for each call and puts what they add into one text after all the results. The same titles stand in that text once per call, and only the last copy is next to what the agent writes.

On the owner's Mac, from 2026-12-28T03:20Z to 13:50Z, hosted Claude sessions of all projects made 16,912 such calls in 10,640 batches, 4,683 of them with two or more calls. The titles took 5.12 million tokens.

A `PreToolUse` hook cannot fix this by itself. It runs before its later siblings are known, so it cannot tell whether it is the last. Leaving the titles out of a later call would keep them once, but not last: other context would follow them.

Claude Code 2.1.358 also runs a `PostToolBatch` hook, once after all calls of a message have ended. Runs on 2026-12-28 showed what it adds stand after everything the calls' own hooks added. They covered batches of one, two, and three calls, a batch with one refused call, a batch whose calls were all refused, one with a failed call, and a subagent's own batch.

## Decision

**Where the provider runs a hook after a batch, that hook gives the titles once for the whole batch, and the calls' own answers leave them out.** The text, the rules in it, and its place right before the agent's next line stay as ADR-0728 and ADR-0822 decided.

- **The handler.** Claude's settings get a `PostToolBatch` group that runs `--every-reply`. It prints the titles for the directory the session works in when the batch ends.
- **A call leaves its titles out only when two things hold.** Otherwise it keeps them, so no batch goes without:
  - **The settings register the batch handler.** The pre-tool handlers of the same settings carry `--batch-end`. A checkout can go back to a commit with older settings while a session runs. Its pre-tool commands then lack the option, and each call ends with the titles again.
  - **The provider was seen to run it.** A provider version without the event ignores it in silence. The batch handler therefore leaves a mark for the session at its first run and prints nothing, since that batch's calls carried their titles. From the next batch on it prints them. A resumed session may run in another version, so its start removes the mark.
- **A refused call** keeps its reason and leaves the titles to its batch, as any other call does.
- **Codex** declares no such hook (`KnowledgeDeliveryReading.batchAnswer` is absent), so its calls keep their titles. So does a hosted session whose merged settings predate the group.
- **The record.** A call's delivery record still names the titles, as what ends its batch. As before, it says what Lervo chose to give, and not that the model saw it.
- **The mark** is an empty private file in `batch-hook-seen` in the user state directory, named by the digest of the provider and its session. It does not depend on the working directory, which a call may change inside a batch. Past 512 marks the oldest go until 384 are left. When the mark cannot be kept, the hook says so with the error code on standard error, which the transcript keeps, and each call keeps its titles.

A batch's hook input holds every result of its calls. No handler reads them, so the launcher drops them before it asks the context server, and their size never refuses the input.

## Measurement

| Measure                                                    | Before                | After               |
| ---------------------------------------------------------- | --------------------- | ------------------- |
| Title tokens, the 10,640 batches above                     | 5.12 million          | 3.30 million (−35%) |
| Korean progress lines after a tool result, 16 runs         | 70 of 70              | 54 of 54            |
| Titles in those runs, 384 calls in 128 batches in each arm | 384                   | 128                 |
| Hook processes for a batch of _n_ calls                    | _n_, before the calls | _n_, and one after  |

- **Tokens** are a recount of recorded answers. The first batch of each of 143 starts and resumes keeps one copy per call, as the code does. Later requests that read the titles from the cache again are not counted.
- **Progress lines** are lines in a message that also calls a tool. Both arms ran the same English review task on `claude-opus-5-6`, with English results and other English context, and differed only in where the titles stood. The bar is ADR-0728's: 90% in a group of at least 30 lines.
- **The built CLI** ran in one real session of four batches: the first kept its titles per call, and each of the other three ended with them once.
- **Time.** An agent now waits for one more hook after each batch. The installed `--every-reply` handler does the same work before a call, and Claude Code waited 78 ms for it at the median and 174 ms at the 95th percentile (212 calls that day). That is within the 200 ms target for a hook, but it adds to the calls' own hooks.

Limits: the language runs used stand-in hooks that print the installed text, on one short task. Nothing here was measured on an installed release.

## Rejected alternatives

- **Leave the titles out of a call when an earlier call of the message had them.** It saves 0.73 million tokens where the later answer holds nothing else. Elsewhere the titles would no longer be last.
- **Turn on by provider version.** It needs a list of versions, and the settings file is shared by hosts with different ones. The mark reads what the provider did.
- **Rely on the mark alone.** A session whose checkout goes back to older settings would lose the titles until its next start.
- **Drop the second `PreToolUse` group.** A provider without the event would lose the titles for those tools, and nothing would tell.

## Verification

- `apps/cli/test/terminal-batch-ending.test.ts`: the first and later batches, another directory, settings without the batch handler, a resume, another session, Codex, a mark that cannot be written, the record, and the bound on marks.
- `packages/repository-knowledge/test/terminal-integration.test.ts`: the merged settings of Claude and Codex.
- `apps/cli/test/terminal-hook-launcher-socket.test.ts` and `apps/cli/test/terminal-hook-input.test.ts`: a batch whose results pass the input bound.
- **After release and install**, over the first whole UTC day:
  - Count titles for each batch from the second one on. More than one, or none, in a batch of a session whose settings register the handler is a defect.
  - Run ADR-0728's language scan on lines after a tool result. Below 90% in a group of at least 30 lines, the calls carry their titles again before anything else is tried.
  - Report the `batch` kind of `lervo terminal hook-times`. Above 200 ms at the 95th percentile, the cost goes back to this decision.
