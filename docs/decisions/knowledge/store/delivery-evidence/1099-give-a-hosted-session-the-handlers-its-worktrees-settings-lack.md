# ADR-1099: Give a hosted session the handlers its worktree's settings lack

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0632](../../../execution/applications/0632-build-the-ade-as-the-platform-where-the-core-works.md) (which hooks a hosted launch adds), [ADR-1075](1075-end-each-batch-of-tool-calls-once-with-the-every-reply-rule-titles.md) and [ADR-1096](../call-acts/1096-give-a-start-enough-parts-for-every-rule-its-session-is-due.md) (how their handlers reach a session)
Related: [ADR-1076](../../../execution/providers/resource-limits/1076-start-a-running-sessions-provider-again-when-its-settings-are-outdated.md) (sessions that already run), pli_0c971bfd

## Context

Claude Code reads the project settings of the folder a session works in. `lervo upgrade` writes them only in the repository's own checkout, and an agent's worktree holds what its branch committed. A release that adds a handler therefore reached no agent until someone committed the settings and every worktree merged them.

On 2026-12-29 at 05:20Z, 11 hours after 0.109.0 was installed, Sena read the settings of every worktree. The `PostToolBatch` handler of ADR-1075 was in 1 of 22 worktrees of lervo and 1 of 339 of axli, both the repository's own checkout. Of the 30 worktrees where a session had run that day, none had it. The four further rule parts of ADR-1096 would have waited the same way.

A hosted launch already added handlers that no settings file has, but it knew only the base events, the claim handler, and one every-reply group. It took a worktree with an old set for a covered one.

## Decision

**A hosted launch compares the worktree's settings with everything the installed CLI would write, and its session's own settings file adds each handler that is missing.**

- **One source.** The full set is read from what the installer writes into an empty file. A handler added to the installer needs no second list.
- **What counts as there.** A handler with the same event and option, in any settings file the provider merges, whatever its matcher. A rule part that covers only some session sources is added for the others. No handler is added beside one that runs.
- **The end of a batch.** A call leaves its titles to the batch only when its command says that the settings run the batch handler. Older commands do not say it. A session whose own file adds that handler has the variable in its environment instead. The second condition of ADR-1075 stays: the provider must have been seen to run it. A `claude` process that an agent starts inherits the variable but has a session of its own, so its calls keep their titles.
- **A worktree that catches up.** Claude Code 2.1.358 took a changed project settings file into a running session (one run). After a merge both files can run the same handler. An added handler therefore names the worktree in its command, and answers nothing once that worktree's settings run it too. The batch whose own call changed the settings gets no titles: the file already holds the handler, but the provider runs it only from the next batch or message on (Nari, 3 of 3 runs). The next batch has them once. Two handlers of one batch start together, so neither can see whether the other will answer; a claim on disk at every batch would close a gap of one batch for each merge, and is not worth its cost.
- **The count of rule parts** at a session start includes the session's own file, so the last part that runs is the one that says how many rules follow. `/clear` gives the session another ID while its process, system prompt, and settings file stay. The launch's evidence ([ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md)) then follows to the new ID and names the session the launch started, so that file still counts and the rules the system prompt holds are not sent again. A `claude` that an agent starts inherits the launch ID and can clear too, while its system prompt holds none of those rules. So every start of the launched session notes the provider process in the evidence, and a clear takes the evidence along only in that same process. Where a provider names no process, nothing follows, and the rules come again.
- **Sessions that already run** get the handlers at their next start, which any rest of 10 minutes brings. They are not started again for it. The same Claude Code did not read a changed `--settings` file (one run), so only a new process would help, and the one renewal ADR-1076 measured wrote 160,000 tokens to the prompt cache. ADR-1075's saving was 1.84 million tokens over 153 starts, about 12,000 for each.

## Evidence

One real Claude Code session in each arm, on 2026-12-29, with the built CLI, in a worktree whose settings had four rule parts and no batch handler. Each made six calls in three batches.

| Batch          | Titles before | Titles after |
| -------------- | ------------- | ------------ |
| 1, one call    | 1             | 2            |
| 2, two calls   | 2             | 1            |
| 3, three calls | 3             | 1            |

The first batch has them twice, as ADR-1075 decided. Its later batches end with them once.

The same build then read the settings of the 30 worktrees of lervo and axli where a hosted session had run in the last day, at 05:40Z. It counted, in each, the handlers of the merged files and of the session's own file.

| Sessions                       | As they run | At their next start |
| ------------------------------ | ----------- | ------------------- |
| Without the end of a batch     | 29 of 30    | 0 of 30             |
| Without all eight rule parts   | 29 of 30    | 0 of 30             |
| Without a compaction hook      | 0 of 30     | 0 of 30             |
| With a handler that runs twice | 0 of 30     | 0 of 30             |

Not measured: an installed release, and how much of the day's tokens it saves. The count of titles for each batch of ADR-1075 is taken again after install, over sessions started since. From a session's second batch on, a second set of titles is a defect, and so is none, except in the batch whose own calls changed the worktree's settings file. That batch is counted apart.

## Rejected alternatives

- **Commit the settings and merge main everywhere.** Each release that changes a handler would wait for every branch. It stays useful for terminal sessions, which Lervo does not launch.
- **Let `lervo upgrade` write every worktree.** The files belong to their branches, and an uncommitted change there would block the agent's next merge.
- **Run all handlers from the session's file and silence the worktree's.** Every hook would start two processes.
- **List the two missing handlers.** The next handler would need the same repair.

## Consequences

- A hosted session of a repository without any Lervo hooks now also gets the knowledge handler and the rule parts.
- After a merge brings a handler, the provider runs one more process for it until the session's next start, and that process prints nothing.
- A worktree's older launcher and command still run for the handlers it has. They call the installed CLI, as before.

## Verification

- `apps/cli/test/hosted-terminal-hooks.test.ts`: an older branch's settings get what they lack and no handler runs twice, no hooks at all, partial sources, and the launch's environment.
- `apps/cli/test/session-running-handlers.test.ts`: a worktree that gains a handler, a call that moved to another folder, and the count of rule parts, also after a clear, and for a process an agent started, before and after its own clear.
- `packages/adapter-contract/src/hosted-session-checks.ts`: an adapter writes every handler, its time limit, and the environment.
