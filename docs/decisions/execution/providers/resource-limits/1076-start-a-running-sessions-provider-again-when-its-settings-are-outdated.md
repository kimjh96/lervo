# ADR-1076: Start a running session's provider again when its settings are outdated

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-1055](1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) (when a running session takes the new window), [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md) ("Sessions on outdated settings"), [Lervo ADE core link](../../../../specifications/execution/product-surfaces/ade-core-link.md), [Lervo ADE session host protocol](../../../../specifications/execution/product-surfaces/ade-session-host-protocol.md)
Related: [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md) (when a session is not resumed), pli_3e3aa759, pli_9189c1eb

## Context

ADR-1055 removed the fixed compaction window from the settings Lervo writes. Its installed release changed nothing for the sessions that were already running, and those were the busy ones.

- **A provider reads its settings once.** A probe of Claude Code 2.1.358 started a process with a 200k window. Its window stayed 200k after its settings file was rewritten and after an `apply_flag_settings` request. Only a new process took another window.
- **A busy session never gets a new process.** The session host ends a provider after 10 minutes of rest. On the owner's Mac on 2026-12-28, 10 of 17 hosted Claude processes still ran on the old 200k window. The oldest was 34.5 hours old, and those 10 had compacted 12 to 333 times each.
- **Most turns follow at once.** Of 281 turns that rooms gave to agents, 203 came within 5 seconds of the agent's previous answer (Orin, pli_9189c1eb). A renewal that only looks at turns arriving at a session at rest misses them.
- **An ordinary end would cost the conversation.** Of the 10 old sessions, 7 had a transcript past the 256 MiB bound of ADR-0821. Ending one and opening it again would start a new session without its context.

The window is one case. Any setting that Lervo stops writing or writes otherwise has the same gap.

## Decision

**A session that runs on outdated settings has its provider started again right before its next turn, under the same session, when that cuts nothing.**

- **Who knows.** The settings file of a session holds what its provider started from. The adapter says whether a launch now writes a setting otherwise. Hook handlers do not count, because they always run the version of Lervo that is installed. A launch that only names a running session leaves an outdated file as it is, so the file stays true.
- **When.** The core answers with the opening of a stream decoder. The session decides right before it writes any turn: one that waited in its queue, one that arrives, or one the owner wrote.
- **What holds it off.** A running turn, a turn being stopped, a question for the person, and any background work the provider reports, also past the 30 minutes for which such work keeps a session from resting.
- **How.** The next launch is prepared while the provider still runs. It resumes this session whatever its transcript's size. The session then checks again, ends its provider as a rest does, and the next one starts. Turns that wait, or come meanwhile, go to the new run once each: what the owner wrote first, then delivered turns in order.
- **When it fails.** Before the provider is asked to end, any failure leaves it running, and it takes the turns. The next turn's end allows another try. When the next provider does not start, waiting turns go back to whoever gave them, as after any end. A session the owner stops meanwhile stays stopped.

## Rejected

- **Ending old sessions by hand, or at an upgrade.** It cuts running work and loses the context of sessions past the bound, and the next changed setting needs it again.
- **Renewing when a delivery arrives.** It was built first. Queued turns and the owner's own words went past it.
- **Changing the window of the running process.** Claude Code offers no way that works.
- **Shortening the rest.** A session whose turns follow each other does not rest at all.

## Verification

- **Before merge.** `apps/ade/session-host/tests/renewal.rs` runs a session host with a provider process and covers each point above. Each decision was removed once to see a named test fail. CLI tests cover the settings file, the core's answers, and a renewal past the transcript bound.
- **After install.** `session.renewal` entries by outcome, the number of hosted processes on the old window, and where real compactions start. None of this is measured yet.

## Consequences

- Both the CLI and the ADE need this release. With either one older, sessions behave as before.
- A decoder that opens during a turn learns of the settings then, so that turn still runs on the old provider and the next one renews.
- A renewal resumes the session, so its first call may miss the provider's prompt cache once. The cost per renewal is not measured.
- A turn waits for its renewal: at most 20 seconds for the core to prepare, at most 8 seconds for the provider to end before it is killed, and the start itself.
- **Schedules.** Claude Code restores unexpired `CronCreate` tasks when a session is resumed, by its documentation. A pending `ScheduleWakeup` is not reported as background work and may be lost. The newest 60 transcripts held 2 such wakeups, both 25 minutes long, which the 10-minute rest already ends today, and no `CronCreate`.
- Between the end of one run and the start of the next, no run holds the session. A message the owner sends in that moment is refused with `session_not_found`, and the app opens the session again and sends the message once more. This happened 3 times in 60 randomized runs (Orin, pli_223e73ab).
- A session without an agent is not renewed. It takes current settings after its next rest.
- A change of the user's own settings is not compared. It applies at the provider's next start.
- Claude Code's own window is outside Lervo. A session renewed after an update of Claude Code also runs on that version.
