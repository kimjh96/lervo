# ADR-0744: Escalate repeated owner rule violations and check lines at the next tool call

Status: `proposed` (the ADE does not hold a message yet; denied calls, refused moves, and problem verdicts are not counted)
Decision date: 2026-12-06
Amends: [ADR-0738](turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (turn violations as weight evidence, judging a long turn before it ends, the second `Stop` of a hold that names an earlier turn), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (weight evidence)
Amended by: [ADR-0852](0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (which lines the next tool call checks: every agent, not only step 2), [ADR-0854](turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (A line check at the next tool call: built for every `turn_words` owner rule, with every other judgment's breaks), [ADR-0924](turn-judgment/0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md) (the prompt line of a repeat), [ADR-0955](turn-judgment/0955-ask-again-whether-a-rule-is-in-force-before-acting-on-its-break.md) (ended rules)
Amended by: [ADR-1133](delivery-evidence/1133-check-a-suspected-break-in-the-turn-it-stands-in.md)
Related: [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md), [owner rule turn judge replay](../../../evidence/quality/owner-rule-turn-judge-replay.md)

## Context

CLI 0.90.0 shipped the turn judge of ADR-0738 (#1299). At each turn's first `Stop`, a judgment and an independent check decide each owner rule as `kept`, `violated`, or `not_judgeable` from the turn's own words. A confirmed violation holds the turn once.

The figures come from copies of the host-private judgment record and the project's Claude transcripts for 13:43 to 14:55 UTC on 2026-12-06. The [enforcement baseline](../../../evidence/quality/owner-rule-enforcement-baseline.md) has the tables. [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) places a check for every rule. This ADR covers what happens when a check finds a breach again, when a turn never reaches its check, and when a hold's correction goes unrecorded.

### Held turns repeat

From 13:42 to 14:42, 13 confirmed violations named three rules: `c57d` (language) 11 times, `f6e5` (reconcile open work) once, and `5a63` (hand-overs) once. A hold sends a violation back, but nothing follows a second or a third. Eren's turns were held for `c57d` at 14:08, 14:14, 14:22, and 14:25. Juno's last three language violations each came after an earlier one had been sent back.

Only the language rule has enough violations to measure, so the rates below are for it. They show what a hold changes. The confirmed lines were short progress lines written right after an English tool answer, such as a command's output or Lervo's own rule text. From every transcript of the project's conversations:

- Before the judge shipped (08:58 to 13:43), 364 of 1443 lines were English (25.2%). After it, from 13:43 to 14:42, 30 of 392 (7.7%).
- After it, 30 of 363 lines right after a tool answer were English (8.3%); 0 of 17 lines right after a user message.
- 5 of 69 lines 2 to 15 lines after a hold were English (7.2%), against 24 of 302 with no recent hold (7.9%).
- 17 of 220 lines within 10 lines of a compaction were English (7.7%), against 13 of 172 later lines (7.6%).
- 29 of 313 lines after a Bash answer with Lervo's English context were English (9.3%), against 1 of 39 without it (2.6%).

The cause, from these transcripts: a hold puts right the line it quotes but does not change the rate of the lines after it, and nothing acts on a second or third breach of the same rule by the same agent. No line is checked before its turn ends. Compaction does not explain it.

In a terminal, no hook runs between the model writing a line and the owner seeing it. The hosted hook events are `SessionStart`, `PreCompact`, `UserPromptSubmit`, `Stop`, and `PreToolUse` (`packages/adapter-contract/src/hosted-session-hooks.ts`). There, the earliest point that can act on a line is the session's next tool call.

The ADE is different. A native ADE session's stream decoder runs in the resident process (`apps/ade/core-link/src/decoder.rs`, served by `apps/cli/src/core-link-server.ts`). The ADE draws only the decoded events, an agent message as `DecodedEvent::Delta` to `Decoded::Conversation` (`apps/ade/core-link/src/events.rs`). So the core sees every line before the ADE draws it. Every room agent's transcript for the window records the `sdk-cli` entrypoint of these native sessions, so all 12 confirmed lines passed through that decoder.

### A long turn is judged late, and partly never

Haru's session `e774ee9b` was idle from 12:59 to 14:36. Its next turn started at 14:36:20 and ended at 14:54:50. It wrote 28 messages and made 80 tool calls. Within the hour above, the session has no judgment at all, because its only turn had not ended.

Its `Stop` judged only the messages from 14:49:05 on. At 14:48:53 a background task's notification arrived inside the turn, and `UserPromptSubmit` ran for it. Each session has one open-turn marker, and a new prompt's marker replaces it (`apps/cli/src/terminal-open-turns.ts`), so the turn's range restarted there. The 18 messages from 14:36:25 to 14:48:54, 12 of them English, were never judged. In the transcripts of the room and its sub-conversations from 13:43 to 14:55, 4 of 87 prompts arrived inside a turn that had already written words. Each next judgment started at the queued prompt's line, and the 37 messages before them, 18 of them English, were never judged. The cause: a prompt inside a turn replaces the marker and drops the range before it.

### A hold that names an earlier turn records no correction

When a turn's own judgment does not finish before its `Stop`, the next first `Stop` of that session judges it together with the new turn (`apps/cli/src/turn-judgment-stop.ts`). If the earlier turn broke a rule, the new turn is held with a quote that says "an earlier turn that ended at". The earlier entry is marked `held`. The hold reached Mira at 14:12:35 for her turn of 14:04:40, and Eren at 14:22:22 for his turns of 14:08:07 and 14:14:06.

The second `Stop` finds its entry by the open-turn marker or, failing that, takes the session's newest entry only if that entry is `held` (`firstStopEntry` in `apps/cli/src/turn-judgment-after-hold.ts`). So it never records `afterHold` on the earlier entries. When the new turn kept every rule, as Mira's at 14:12:20 did, its own entry is not `held`, and no `afterHold` is recorded at all. The cause: the first `Stop` marks the entry whose words broke the rule as `held`, but the second `Stop` looks only at the entry of the turn that was held.

## Decision

### Repeats escalate, for every rule

Lervo counts confirmed violations per agent and rule over a rolling 24 hours, at most one per turn. It counts turn holds, line denials, denied calls, refused moves, and `problem` verdicts that name the rule, so every point of ADR-0743 feeds the same count.

1. **First.** The point's own action: a hold, a denied call, a refused move, a failed check, or a `problem` verdict.
2. **Second.** The agent's next prompt answers, in every session, carry its violations of that rule in the last day with their quotes. A rule the owner has ended adds none, here or in step 3's item. For a `turn_words` rule, the line check below turns on for that agent and rule.
3. **Third and later.** At the third, Lervo records each of the three as `knowledge.rule.violation_observed`, naming its evidence digest, and each later one as it comes. Three such events in 30 days raise the rule to `required`, as the [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) defines. The acknowledgement gate then holds a commit, push, merge, or claim until the session acknowledges the rule. An `owner_rule_repeated` attention item names the agent, the rule, the count, and the newest quote. It is non-blocking, `actionOwner: user` (the attention contract's name for the owner), and `requiresUserAction: false`.

This amends ADR-0738, which recorded no turn violation as weight evidence. A turn violation counts only when its independent check confirmed it. The replay measured that pair at 36 of 36 named language lines correct ([replay](../../../evidence/quality/owner-rule-turn-judge-replay.md)), and all 12 language lines confirmed from 13:43 to 14:31 are English.

### A line check at the next tool call

A `PreToolUse` starts a line check in two cases:

- The agent is at step 2 or higher for a `turn_words` rule. The check reads that agent's step 2 rules.
- The turn has run 10 minutes since it started or since its last line check, with no `Stop`. The check reads every `turn_words` rule the turn received. This is the point for a long turn.

The check works in two steps:

1. The hook reads the agent's new words from the transcript since the last check and hands them to the resident context server. It does not wait. The server judges them with the same two calls as the turn judge and records the result as a part of the turn's judgment.
2. Each later `PreToolUse` reads the results that arrived. A line the judge named and the check kept denies that tool call. The denial quotes the line and asks the agent to restate it and run the call again. The next call runs.

The check never waits inside the hook, so the hook stays within its 3-second budget. At `Stop`, the turn judge reads only the words after the last finished part. A part that did not finish is judged there, as before, and is never counted as kept (owner rule `rule_71ba2fb394f82b0827829cd2`). A line already put right at a line check does not hold the turn a second time.

### In the ADE, a line is checked before it is drawn

In a native ADE session, the core starts the line check when the decoder finishes an agent message, not at the next tool call, in the same two cases as above. For an agent at step 2 or higher for a `turn_words` rule, the core also holds that message's deltas until its check returns, for at most 8 seconds:

- A kept message is drawn as written.
- A confirmed message is not drawn as written. The ADE shows in its place that Lervo held a message for the rule, with the written text behind a disclosure. The agent's next tool call is denied with the quote, as above, and the restatement is drawn when it comes.
- A message whose check did not return in time is drawn marked as unchecked, never as kept, and the turn judge reads it at `Stop`.

Only agents who already repeated a rule wait. An agent at step 1 streams as now. The notice in place of a held message is an ADE surface and goes through the ADE design review.

### A prompt inside a turn keeps the turn's range

When a new prompt's marker replaces a marker that no `Stop` closed, the new marker keeps the old marker's transcript start. The next `Stop` judges every word since the last judged one, including an interrupted turn's, which was shown and never judged. This is a fix to the ADR-0738 implementation and ships before the rest of this ADR. The record starts a new turn where the session's recorded turns end, because a marker also outlives a judged turn whose Stop was never observed, and carried a judged start: 563 of 2,605 consecutive judgments overlapped in the week to 2026-12-25, 2 since 2026-12-24 (pli_8adf0486).

### The second `Stop` records the correction of every entry its hold named

The first `Stop` that holds marks its own turn's entry as `held` whenever it holds, also when every quoted violation came from an earlier turn. Each earlier entry it quoted gets `held` and the held turn's key. The second `Stop` judges the words written after the hold against the union of the rules those entries broke. It writes the same `afterHold` to its own entry and to every entry that names its turn key. This is a fix to the ADR-0738 implementation and ships before the rest of this ADR.

## Implementation order

1. The ladder over turn holds. `ownerRuleRepeats` counts the turn judge's confirmed violations, including what a turn wrote after its hold, on the turn that wrote it. The second step adds one line per repeated rule to each of the agent's prompts, with the newest three quotes. The third step is the resident cycle `runOwnerRuleRepeatCycle`, run only by the host that applies owner rules: it records `knowledge.rule.violation_observed` with source `check_failed` and a per-turn evidence digest, raises a `normal` owner rule to `required`, returns a rule Lervo raised after 30 days without a violation, and names in its result each rule it did not raise or return. `owner_rule_repeated` and the day report's escalation steps read the same count. When the judgment record exists but cannot be read, the prompt says so and the cycle writes nothing.
2. The other points of ADR-0743 join the count once each records its result: denied calls and refused moves, and `problem` verdicts. Until then, the count holds turn holds only.
3. The line check at the next tool call.
4. The ADE hold, after the ADE design review.

## Rejected alternatives

- **Treat repeats as a language problem and write Lervo's own context in the conversation language.** Two of 13 violations named other rules, and the rates above do not show that Lervo's English text causes the lines: 9.3% after it against 2.6% without it, where the 2.6% is one line in 39. It stays open as follow-up, but it is not the cause.
- **Count English characters in each line.** ADR-0738 rules out keyword and character-count matching of model output.
- **Wait for the line check inside `PreToolUse`.** One judgment takes 4 to 6 seconds; the hook has 3.
- **Hold every ADE message until it is checked.** At about 340 lines an hour, every agent's every line would draw 4 to 6 seconds late, and outside the ADE no such point exists. The hold is spent only on agents who repeated a rule.
- **Line checks on every tool call for every agent.** At about 340 lines an hour across the room, that is a call for nearly every tool call. The ladder spends it on agents who repeat, and the 10-minute rule on long turns.

## Consequences

- In a terminal, no line can be stopped before it is shown. In the ADE, only the lines of agents at step 2 or higher wait for a check. The aim is that no confirmed violation stays uncorrected and that the rate falls, not that no violation is ever written.
- An agent at step 2 or higher in the ADE sees its messages drawn up to 8 seconds late.
- A long turn costs one extra judgment per 10 minutes.
- The `required` raise now has a second evidence source. A raise applies to the rule, so one agent's repeats put the acknowledgement gate in front of every agent's consequential actions for that rule. It still returns to `normal` after 30 days without a violation.
- The rule lifecycle's weight evidence and the attention report contract (`owner_rule_repeated`) change with the implementation.

## Verification

- Escalation: replay the copied judgment record of 13:43 to 14:31. Counting turns, Juno reaches step 2 at 13:52 and step 3 at 14:16, Eren at 14:14 and 14:22, and Mira at 14:16 and 14:21. The record holds a third language turn of Mira's at 14:21:08, which an earlier draft of this sentence left out. A test that a denied `gh pr review` (ADR-0743) counts toward the same ladder as a hold.
- The line check: a test that a confirmed line denies the next call once and the call after it runs, and that a check still running at `Stop` leaves its words to the turn judge.
- The ADE hold: a core-link test that, for an agent at step 2, a confirmed message is not drawn as written, a kept one is drawn, and one whose check passes 8 seconds is drawn marked unchecked; the core's turn record shows each line's check.
- A long turn: replay Haru's turn of 14:36 to 14:54. A check starts at the first tool call after 14:46:20 and finds its `c57d` violations before `Stop`. A test that a prompt arriving inside a turn keeps the marker's start, so the `Stop` judges from 14:36:25.
- The second `Stop`: a test replaying Mira's 14:12 and Eren's 14:22 holds, in which every quoted entry and the held turn's own entry get `afterHold`.
- In use: one day after install, every confirmed violation in the daily report of ADR-0743 has a line denial or a hold with an `afterHold`, and no turn ran more than 10 minutes without a check.
