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

## Amendment, 2026-12-29: a turn that does not end

Status: built (pli_0dfcc5e2, decided in pli_c5e7f406). Not yet measured in the installed app.

**What was seen.** The first release of this decision was installed at 2026-12-28T18:48Z. By 20:01Z one of the 7 sessions on the old window had been renewed, right after its turn ended by itself. The other 6 were still inside one turn, and one of those turns was 16.9 hours old.

- **How many.** Of 2,860 turns in 4 days, 16 ran for more than 4 hours and 4 for more than 12. The median was 3 minutes.
- **Why they do not end.** All 16 took in new input while they ran: calls that Lervo offers to a running turn ([ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md), "Calls that fall due during a turn"), and results of the agent's own background commands. One 10.5-hour turn took nothing from Lervo, so holding those calls back would not end every long turn. Whether each turn would have ended without the input is unknown.
- **Asking is not enough.** One agent was asked to end its turn. It did so 14 minutes later, Lervo's Stop hook held the turn for document checks and rule findings, and the turn went on for more than 30 minutes with other work.

**Decision.** A turn on outdated settings is paused once between two model calls, its provider starts again, and the same turn goes on at once.

- **Where it pauses.** The session's `PreToolUse` hook answers `continue: false`. Claude Code then runs that batch of calls to its end, keeps the results, and ends the turn with `hook_stopped` before the next model call. Sessions that already run have this hook, so it reaches them too, and it adds no process to a tool call.
- **When it may.** The core offers the pause to a session with an agent while its settings are outdated, a turn runs that the owner did not stop, no background work is reported, and a tool call ran since the core opened the session's decoder. The last one makes sure that the model has read every message written before this core knew the session. The core withdraws the offer as soon as one of these ends.
- **Who takes it.** One hook of the main agent, by renaming the offer's file, so no second hook can. A subagent's call never takes it, nor does a call that a rule refuses. A question for the person needs no condition: it is a call of the batch, so the batch ends only after the answer.
- **What follows.** The core tells its own pause from a stop by another hook by that renamed file. It gives the session a turn for the same work, which says that nothing was cut, and the session host starts the provider again before that turn, as before any other. The turn goes on also when no new start came of it.
- **The owner's words come first.** A message that arrives at the pause is written before the turn that goes on. If it begins long work itself, that turn may be paused too.
- **How often.** At most 3 times for one opening of a session. After a pause without a new start, the next one waits until the provider reports on its background work.
- **What it is not.** The pause does not end the work: the record stays with the agent, and no turn-end check runs. The conversation does show the turn as finished for the seconds of the new start, and then a line from Lervo.
- **When it fails.** An offer that a hook cannot take leaves the turn as it is, and the hook says `turn_pause_failed` with the system's code. When the turn that goes on cannot be written, the paused turn counts as cut off and its work is given again.

**A message between two turns.** Between the end of one turn and the start of the next, prompt hooks run for seconds, and by default nothing on Claude Code's stream says that a turn has begun. Lervo took the session as resting then. A message the owner sent 0.3 seconds before a pause was dropped with the old process, and Lervo gave it again after 187 seconds. The same gap was open at the ordinary end of a turn, and before a turn that Claude Code begins by itself.

- **Claude Code says its state.** Hosted sessions now start with [`CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS`](https://code.claude.com/docs/en/env-vars). Claude Code then writes `running` as it takes work up, before those hooks, and `idle` once nothing waits. Lervo ends a turn at its `result` only when nothing follows. Otherwise the turn ends as the next one begins (`packages/adapter-claude/src/hosted-turn-rest.ts`).
- **Every turn has an end.** `idle` also comes after a prompt hook refused the message, which Claude Code never repeats. An earlier version of this change compared the words of each repeated message with those written. A refused message, or one that Claude Code trimmed, then left the session at work without an end (Orin, pli_5b89c93e).
- **After a new core.** A core that opens a session inside a turn has not heard its state yet. Until it does, a message that was written and not repeated holds the turn's end. It counts messages and compares no words.

**What the model reads at the pause.** Claude Code shows the model the hook's reason. The first wording made a small model take the pause as a request to stop, and it left the owner's next words undone for 44 to 223 seconds (8 of 8). The wording now says that nobody asked it to stop.

**Evidence.** The built CLI ran in a home of its own with the session host of ADE 0.27.32, the repository's hooks, and Claude Code 2.1.358, on 2026-12-29. The test set the old window again before each pause. Every run used `claude-haiku-5-5` except one long conversation on `claude-sonnet-5-6`. No call was missing or ran twice, and no message was lost or done twice.

| Scene                                   | Runs | Calls                                      | New starts | Result                                                                                                                                                             |
| --------------------------------------- | ---- | ------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plain turn                              | 1    | 24                                         | 3          |                                                                                                                                                                    |
| Past 200k tokens of context             | 2    | 48                                         | 6          | no compaction, no call that wrote over 50k tokens to the prompt cache                                                                                              |
| A subagent in the foreground            | 2    | 32 of subagents, 16 of the main agent      | 4          | each new start came after the subagent's last call                                                                                                                 |
| Background work                         | 2    | 40 in the background, 52 of the main agent | 1          | each run paused once with no new start while background work ran; the second run used the later build and started again after that work ended                      |
| The owner writes at the pause           | 3    | 90 and 12 messages                         | 10         | messages done 3.5 to 9.7 seconds after they were sent in two runs, within 6 seconds of the pause in the third; 2.5 to 5.8 seconds with no pause near               |
| The owner's message asks for long work  | 1    | 16 and 12                                  | 2          | both works done, the second new start inside the owner's work                                                                                                      |
| The owner presses Stop within 6 seconds | 1    | 4 stops                                    | 2          | 4 of 4 stayed stopped and answered the next message                                                                                                                |
| Owner rules and a lesson                | 2    | 36                                         | 6          | the rule for every reply was given again after each start (6 of 6), the lesson too in the run that had one (3 of 3); both rules were followed after the last pause |

From the end of the core to the new start took 3.5 to 4.0 seconds in the plain turn and 8.6 to 19.3 seconds past 200k tokens.

**The gap once more.** After Orin's finding, the scenes that meet the gap ran again with the state lines, on the same day.

| Scene                                                    | Runs | Result                                                                           |
| -------------------------------------------------------- | ---- | -------------------------------------------------------------------------------- |
| The owner writes at the pause                            | 5    | 28 of 28 messages and 132 of 132 calls, none twice, 28 new starts                |
| A message that a prompt hook refuses, sent inside a turn | 1    | the next turn Lervo owed came after 46 seconds, once its 45-second wait was over |
| A message with a line break at its end                   | 2    | the same, after 43 and 45 seconds                                                |
| Plain turn                                               | 1    | 24 of 24 calls, 3 new starts                                                     |
| A subagent in the foreground                             | 1    | 24 of 24 calls, 2 new starts                                                     |
| Background work                                          | 1    | 46 of 46 calls, 1 new start, 1 pause without one                                 |
| Owner rules                                              | 1    | 18 of 18 calls, 3 new starts                                                     |

One run before the last change lost 3 of 4 messages: that build waited for a state line only, and a core that opened inside the turn had heard none.

**Limits.**

- Each count is small, and most runs used a small model. The installed app was not measured.
- A new core does not know of background work that started before it. It may pause once without a new start. The turn goes on, and the pause comes again after the background work ends.
- A session that a release up to 0.109.0 started writes no state lines. There, a message that the owner's own prompt hook refuses, sent after the model's last step of a turn, holds that turn's end until something else begins a turn. It ends with the session's next start.
- The terminal records the paused part of the turn as one that ended without a Stop. The next prompt settles it.
- When the owner's message comes first and the agent then finishes the earlier work too, the turn that goes on finds nothing left to do. It costs one short turn.

## Rejected

- **Ending old sessions by hand, or at an upgrade.** It cuts running work and loses the context of sessions past the bound, and the next changed setting needs it again.
- **Renewing when a delivery arrives.** It was built first. Queued turns and the owner's own words went past it.
- **Changing the window of the running process.** Claude Code offers no way that works.
- **Pausing at `PreCompact`.** It is the rarest boundary, but Claude Code discards `continue` there, and blocking the compaction only lets the turn go on.
- **Pausing with `PostToolBatch`.** It works, but sessions that already run do not have it, and it would add a process to each batch of calls.
- **Turning the state lines on in a running process.** Claude Code 2.1.358 refused `update_environment_variables` in both tries.
- **Telling the agent to end its turn.** It depends on the agent and on the turn-end checks, as the amendment shows.
- **Shortening the rest.** A session whose turns follow each other does not rest at all.

## Verification

- **Before merge.** `apps/ade/session-host/tests/renewal.rs` runs a session host with a provider process and covers each point above. Each decision was removed once to see a named test fail. CLI tests cover the settings file, the core's answers, and a renewal past the transcript bound.
- **After install.** `session.renewal` entries by outcome, the number of hosted processes on the old window, and where real compactions start. The first renewal in the installed app, at 2026-12-28T19:50Z, kept the conversation: 147k tokens before, 174k by the second call after. Its first call wrote 160k tokens to the prompt cache once, and the session passed 200k without compacting. That is one renewal.

## Consequences

- Both the CLI and the ADE need this release. With either one older, sessions behave as before.
- A decoder that opens during a turn learns of the settings then, so that turn still runs on the old provider and the next one renews.
- A renewal resumes the session, so its first call may miss the provider's prompt cache once. The first one measured wrote 160k tokens (one renewal).
- A turn waits for its renewal: at most 20 seconds for the core to prepare, at most 8 seconds for the provider to end before it is killed, and the start itself.
- **Schedules.** Claude Code restores unexpired `CronCreate` tasks when a session is resumed, by its documentation. A pending `ScheduleWakeup` is not reported as background work and may be lost. The newest 60 transcripts held 2 such wakeups, both 25 minutes long, which the 10-minute rest already ends today, and no `CronCreate`.
- Between the end of one run and the start of the next, no run holds the session. A message the owner sends in that moment is refused with `session_not_found`, and the app opens the session again and sends the message once more. This happened 3 times in 60 randomized runs (Orin, pli_223e73ab).
- A session without an agent is not renewed. It takes current settings after its next rest.
- A change of the user's own settings is not compared. It applies at the provider's next start.
- Claude Code's own window is outside Lervo. A session renewed after an update of Claude Code also runs on that version.
