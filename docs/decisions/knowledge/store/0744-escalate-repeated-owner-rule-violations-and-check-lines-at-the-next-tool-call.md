# ADR-0744: Escalate repeated owner rule violations and check lines at the next tool call

Status: `proposed`
Decision date: 2026-12-06
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (turn violations as weight evidence), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (weight evidence)
Related: [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md), [owner rule turn judge replay](../../../evidence/quality/owner-rule-turn-judge-replay.md)

## Context

CLI 0.90.0 shipped the turn judge of ADR-0738 (#1299). At each turn's first `Stop`, a judgment and an independent check decide each owner rule as `kept`, `violated`, or `not_judgeable` from the turn's own words. A confirmed violation holds the turn once.

The figures come from a copy of the host-private judgment record and the room agents' transcripts for 13:43 to 14:31 UTC on 2026-12-06: 64 turns, 62 judged and 2 `unchecked`. The [enforcement baseline](../../../evidence/quality/owner-rule-enforcement-baseline.md) has the tables.

### Held turns repeat

The 11 turns held for `c57d` name 12 lines, all English lines in Korean conversations. Four agents wrote them: Juno at 13:50, 13:52, 14:16, and 14:26; Eren at 14:08, 14:14, 14:22, and 14:25; Mira at 14:04 and twice at 14:16; Orin at 14:29. The holds were delivered: Juno's `Stop` at 14:16:30 and at 14:26:32 each quoted the English line. Juno's last three violations each came after an earlier one had been sent back.

The 12 lines were short progress lines written right after a tool answer. The tool answers were in English, for example a command's output or Lervo's own rule text. Reading the room agents' transcripts gives these rates:

- Before the judge shipped (08:58 to 13:43), 208 of 765 lines were English (27.2%). After it, 17 of 297 (5.7%).
- After it, 18 of 291 lines right after a tool answer in judged turns were English (6.2%); 0 of 16 lines right after a user message.
- 4 of 62 lines 2 to 15 lines after a hold were English (6.5%), against 12 of 217 with no recent hold (5.5%).
- 9 of 173 lines within 10 lines of a compaction were English (5.2%), against 8 of 124 later lines (6.5%).
- 16 of 230 lines after a Bash answer with Lervo's English context were English (7.0%), against 1 of 39 without it (2.6%).

The cause, from these transcripts: progress lines written right after English tool output slip into English at a steady rate of about 6% per line. A hold puts right the line it quotes but does not change the rate of the lines after it. No line is checked before its turn ends. Compaction does not explain it. Lervo's English context may add a little, but 39 lines are too few to tell.

No hook runs between the model writing a line and the owner seeing it. The hosted hook events are `SessionStart`, `PreCompact`, `UserPromptSubmit`, `Stop`, and `PreToolUse` (`packages/adapter-contract/src/hosted-session-hooks.ts`). A line therefore cannot be stopped before it is written. The earliest point that can act on it is the session's next tool call.

## Decision

### A line check at the next tool call

While an agent is at step 2 or higher for a `turn_words` rule of [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) (see below), each `PreToolUse` in that agent's sessions does two things:

1. It reads the agent's new words from the transcript since the last check and hands them to the resident context server. It does not wait. The server judges them with the same two calls as the turn judge, for that agent's step 2 rules only.
2. It reads the results that arrived since the previous call. A line the judge named and the check kept denies this tool call. The denial quotes the line and asks the agent to restate it and run the call again. The next call runs.

The check never waits inside the hook, so the hook stays within its 3-second budget. A line whose check did not finish before `Stop` is judged there, as before. It is never counted as kept (owner rule `rule_71ba2fb394f82b0827829cd2`). A line already put right at a line check does not hold the turn a second time.

### Repeats escalate

Lervo counts confirmed violations per agent and rule over a rolling 24 hours, at most one per turn. It counts turn holds, denied calls, refused moves, and `problem` verdicts that name the rule.

1. **First.** The point's own action, as above.
2. **Second.** The agent's next prompt answers, in every session, carry its violations of that rule in the last day with their quotes. The line check turns on for that agent and rule.
3. **Third and later.** At the third, Lervo records each of the three as `knowledge.rule.violation_observed`, naming its judgment digest, and each later one as it comes. Three such events in 30 days raise the rule to `required`, as the [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) defines. The acknowledgement gate then holds a commit, push, merge, or claim until the session acknowledges the rule. An `owner_rule_repeated` attention item names the agent, the rule, the count, and the newest quote. It is non-blocking, `actionOwner: owner`, and `requiresUserAction: false`.

This amends ADR-0738, which recorded no turn violation as weight evidence. A turn violation counts only when its independent check confirmed it. The replay measured that pair at 36 of 36 named language lines correct ([replay](../../../evidence/quality/owner-rule-turn-judge-replay.md)), and all 12 lines confirmed in the window above are English.

## Rejected alternatives

- **Write Lervo's own context in the conversation language.** The rates above do not show that Lervo's English text causes the lines: 7.0% after it against 2.6% without it, on 39 lines. It may still help and stays open as follow-up, but it is not the cause.
- **Count English characters in each line.** ADR-0738 rules out keyword and character-count matching of model output.
- **Wait for the line check inside `PreToolUse`.** One judgment takes 4 to 6 seconds; the hook has 3.
- **Line checks for every agent all the time.** At about 340 lines an hour across the room, that is a call for nearly every tool call. The ladder spends it only on agents who repeat.

## Consequences

- No line can be stopped before it is shown. The aim is that no confirmed violation stays uncorrected and that the rate falls, not that no violation is ever written.
- The `required` raise now has a second evidence source. A raise applies to the rule, so one agent's repeats put the acknowledgement gate in front of every agent's consequential actions for that rule. It still returns to `normal` after 30 days without a violation.
- The rule lifecycle's weight evidence and the attention report contract (`owner_rule_repeated`) change with the implementation.

## Verification

- The line check: a test that a confirmed line denies the next call once and that the call after it runs, and that a check still running at `Stop` leaves the line to the turn judge.
- Escalation: replay the copied judgment record of 13:43 to 14:31. Counting turns, Juno reaches step 2 at 13:52 and step 3 at 14:16, Eren at 14:14 and 14:22, and Mira step 2 at 14:16.
- In use: one day after install, every confirmed language violation has a line denial or a hold that the agent put right, in the daily report of ADR-0743.
