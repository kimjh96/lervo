# ADR-0738: Judge each turn against the owner rules in force and send violations back

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (what follows delivery), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (hooks read the turn's own messages)
Related: [ADR-0731](../../coordination/work-records/0731-name-the-record-behind-every-next-step-at-turn-end.md), [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [ADR-0608](../semantics/0608-build-every-provider-output-schema-through-one-checked-helper.md)

## Context

Six pull requests changed how owner rules reach a session: #1227, #1233, #1234, #1236, #1254, and #1260. Since CLI 0.88.0 (08:58 UTC on 2026-12-06), every prompt answer and every covered tool answer ends with the full text of the rules for every reply. Agents still break them.

- **Language.** Orin's audit of 2026-12-06 (pli_6037d611) counted 38 agent messages in English after 0.88.0, in 12 sessions. The rule is `rule_c57d6e8be3fe72776cb83c26`: "All language in the conversation is Korean, without exception." Of 21 English progress lines between 09:03 and 09:12 UTC, 18 had the rule's text in the tool answer just before them.
- **Open work.** The owner pointed out four times that a turn ended with related work left untouched (`rule_f6e52295867557027b02aa7c`).
- **What holds.** The rules that a machine checks hold: pull request titles (the commit convention check), hand-overs by name (the `Stop` check of pli_e3e1ed02, which held 46 turns that day), and unchecked checks named as such. The audit's summary: "기계로 막는 규칙만 확실히 지켜집니다." (Only the rules a machine blocks are reliably kept.)

Delivery is therefore not the cause. Nothing judges what a turn did against the rules it received, so a broken rule costs the agent nothing and reaches nobody unless the owner notices.

### What a judgment costs

The figures come from runs on the Mac on 2026-12-06.

- **Volume.** Between 05:00 and 09:00 UTC, 35 sessions ended 421 turns, 105 an hour. The agent's own text per turn had a median of 963 characters, a 90th percentile of 2,021, and a maximum of 4,767.
- **One judgment.** A call with no tools, using `haiku`, read one session's progress lines and the language rule. It answered in 4.3 to 6.0 seconds, with about 4,800 input tokens. For 7 of 8 sessions it named exactly the English lines. For one session it also named two Korean lines that held a version name and `pre-push`.
- **One check.** A second, independent call judged each named line alone. It kept the English line and cleared both Korean ones, in 4.3 seconds each.
- **The share.** While turns run, [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) admits background calls at most four times an hour. A judgment per turn cannot be background work.

## Decision

### The turn end judges the turn

At a turn's first `Stop`, Lervo judges what the turn said and did against the owner rules in force for it. It does this before the turn ends, beside the checks that already run there: reconciliation, names without work, next steps, and living documents.

- **What is judged.** The turn's own words and actions.
  - Words: every text message the agent wrote in the turn, its progress lines and its last message.
  - Actions: the tool calls as the adapter classifies them, which are the paths read and written and the consequential actions. File contents and tool output are never sent.
  - Open work: the agent's open work records at the turn's end, by ID, title, and state, as `lervo work list` shows them. Whether related work was left untouched shows only against them.
  - Bounds: the rules and the agent's words are never cut. Each action is cut to 300 characters, and the actions together to 8,000; past that the judgment is told how many calls it does not see, and a rule whose answer needs them is `not_judgeable`. On 2026-12-06 a turn made a median of 3 tool calls and at most 300, and 90% of turns fit in 5,214 characters of actions.
- **Against which rules.** Each rule the turn selected:
  - every rule placed in `every_reply`;
  - the rules that the turn's writes and actions selected, as `knowledge.turn.rules_checked` records them (#1238);
  - every rule with no narrower scope that is not yet placed.
- **Reading the turn.** The open-turn marker records where the turn's transcript began. The `Stop` hook reads the transcript from there, at most 1 MiB. The adapter turns those lines into messages through a new optional `turnMessages(transcriptLines)` on the knowledge reading, beside `modelContexts`. Core never parses a provider's transcript format (invariant 2). A provider without `turnMessages` is judged on its last message alone, and the judgment says so.

### Which of the 23 rules the judge covers

Orin's audit of 2026-12-06 (pli_3e825cd9) sorted the 23 rules in force by whether a machine checks them and what the day showed. The judge covers each rule whose keeping shows in a turn's words, actions, or open work. Rules about the product's state stay with reviews and checks, because a turn cannot show them. [The coverage table](../../../evidence/quality/owner-rule-turn-judge-coverage.md) maps all 23 rules: twelve are judged, among them the two the day violated (`c57d`, `f6e5`; `f6e5` only against the records the agent holds, since work it never recorded shows nowhere), and eleven product, permission, or policy rules are not. The judgment still answers `not_judgeable` for a rule it cannot judge, so the table is the expected result, and the replay checks it. A rule added later is judged when its answer is not `not_judgeable`, and `lervo knowledge rules violations` lists each rule's `not_judgeable` count, so a new product rule shows as one that reviews must keep.

### Two calls, and code that holds them to the turn

- **The judgment.** One call with no tools reads the rules and the turn as data. For each rule it answers one of:
  - `kept`;
  - `violated`, with the index of the message or action and the shortest exact quote from it;
  - `not_judgeable`, when the turn's words and actions cannot show whether the rule was kept. Examples are a rule about the ADE's craft or a rule about a design principle.

  It judges meaning in any language. Code, identifiers, commands, paths, version names, hashes, and quoted text are not the agent's own words.

- **The check.** For each `violated` answer, a second, independent call reads the rule and only the named message or action. It answers `violation` or `no_violation`.
- **The decision, in code.** A violation counts only when all of these hold:
  - the check agrees;
  - the quote appears in the named message;
  - the rule is one this judgment was given.

  No keyword, pattern, or character count ever decides a violation or skips a judgment.

- **Contracts.** Both response contracts are built with `providerOutputSchema` (ADR-0608).
- **Who answers.** Both calls run through the host's no-capability provider adapter, the same one scope derivation uses, on the provider's fast tier.
- **Budget from the time left.** They run as part of the turn, not as background work, so the foreground share of ADR-0675 does not apply. Claude Code ends a `Stop` handler at its 30-second timeout, and on 2026-12-06 Lervo's `Stop` already reached 30.4 seconds once and passed 10 seconds 181 times in 28,848 runs (Orin, review of #1288). The judgment therefore takes the time left: 30 seconds less what the hook has spent and a 3-second margin for its answer. Below 8 seconds it makes no call and records the turn `unchecked` (`budget`). The checks run in parallel within the same deadline.
- **Written before it is asked.** Before the first call, the turn's entry is written to the judgment record as `pending`. A judgment that finishes replaces it. A handler that the provider ends at its timeout leaves `pending`, and the next reader counts a `pending` entry older than 60 seconds as `unchecked` (`hook_ended`). A turn is never left with no entry.
- **One writer at a time.** Every `Stop` of the host writes the same file, about 105 times an hour. Each write holds `withSqliteFileLock` on the file, reads it, merges only its own entries, and writes it back, as the scope attempt record does (#1260). Waiting for the lock counts against the judgment's time left.

### A violation is sent back in the same turn

- **The first `Stop`.** When the turn holds a confirmed violation, its first `Stop` keeps the turn open once, as the other turn-end checks do. The reason names each broken rule by ID, gives its full text, and quotes what broke it. It asks the agent to put it right before it ends, for example to write the last message again in the conversation's language or to act on the open work.
- **Joined with the other checks.** The reason joins the other checks' reasons in one answer.
- **The second `Stop`.** It lets the turn end, as with every other turn-end check. A violation it still finds is recorded, not held again.

### Each violation is recorded per agent and rule

- **The judgment record.** Each judgment is recorded in the host-private file `.lervo/state/knowledge/turn-judgments.json`. It keeps the newest 7 days, and at most 4,000 judgments. Each entry holds:
  - the time, the agent ID, the session digest, and the turn digest;
  - the provider and model;
  - for each rule: its ID, its content hash, and its outcome;
  - for each confirmed violation: the quote, at most 300 characters, and the digests of both responses.
- **No weight raise yet.** A turn judgment writes no `knowledge.rule.violation_observed` event, so it never raises a rule to `required`. Counted at the audit's rate, the language rule would pass three violations within the first hour of the release and send every session through the acknowledgement gate, on a judgment whose rate of wrong holds is not yet measured. The raise keeps its present sources: check results, review findings, and the owner restating a rule. Whether confirmed turn violations should count is a later decision, made on the record this decision keeps.
- **The attention report.** It shows one `owner_rule_violated` item per agent and rule while the last day holds a confirmed violation. The item is `observed`, non-blocking, `actionOwner: agent`, and `requiresUserAction: false`. It carries the count, the first and newest times, and the newest quote.
- **The audit view.** `lervo knowledge rules violations [--agent <id>] [--since <time>]` prints the judgments.

### A judgment that could not finish is said, then finished later

- **What counts as unfinished.** A call that fails, times out, or answers outside its contract. So does a transcript that cannot be read.
- **What Lervo does.** It records the judgment as `unchecked` with its reason, and lets the turn end, since a turn is never held for Lervo's own failure.
- **Later, as foreground work of the same agent.** An `unchecked` turn is judged again by the next `Stop` of the same session, within that `Stop`'s time left, oldest first, before the new turn's own judgment is held to its budget. That call is the session's own turn work, so it is outside the foreground share as the first one was. A violation it confirms is recorded the same way, and that `Stop` holds its turn once with it, naming the earlier turn.
- **A session with no next turn.** The knowledge resident judges its `unchecked` turns only while no turn runs, under the idle two-call limit of ADR-0675, never through the share. So a provider outage during busy hours leaves a backlog that the sessions' own next turns and the quiet hours drain.
- **The backlog's bound.** An entry still `unchecked` after 24 hours becomes `unjudged` and is never judged; `rule_compliance_unchecked` names how many turns went unjudged.
- **Visible.** `rule_compliance_unchecked` (`observed`, non-blocking) counts the turns still unchecked. A judgment is never passed as kept (`rule_71ba2fb394f82b0827829cd2`).

## Rejected alternatives

- **More delivery.** Six changes moved the text and its place. The rule now sits just before the reply, and agents still break it.
- **A keyword or character-ratio check.** It would be cheap and fast, but the owner ruled out judging model output by keyword. It would also call version names and commands English.
- **Judging in the background.** The foreground share admits four calls an hour against 105 turns, and a late finding cannot hold the turn that broke the rule.
- **Judging at every tool call.** That means about ten times the calls, and a progress line is already written when the next tool call starts.
- **One call without a check.** In the trial, a single call named two Korean lines as violations. Holding a turn on that would teach agents to ignore the hold.
- **Counting turn violations toward the weight raise now.** The language rule would become `required` within an hour of the release, before the judgment's wrong holds are measured.
- **A new event type for violations.** It would need a reader release first and would add nothing the judgment record lacks.

## Consequences

- **Every turn end.**
  - A clean turn ends about 5 seconds later.
  - A turn with a violation is held once and ends about 10 seconds later.
  - Input per judgment: about 4,500 tokens of fixed instruction and provider overhead, as the trial showed, plus the turn's evidence. On 2026-12-06 that evidence was about 1,000 characters of words, 900 of actions, and 5,500 of rules with no narrower scope at the median, about 8,000 tokens a judgment in all, and about 10,000 at the 90th percentile. At 105 turns an hour that is about 850,000 to 1,000,000 fast-tier input tokens an hour, plus one check per suspected violation. As derivation narrows the unplaced rules, the rules' share falls.
- **Rules that cannot be judged from a turn.** Eleven of the 23, in the coverage table. They stay with reviews and checks. Their `not_judgeable` answers are counted per rule, so a rule that is never judgeable is visible.
- **Unchecked turns.** A provider outage leaves turns unchecked, said and judged later by the same session or in quiet hours, never passed. After 24 hours they are counted as unjudged.
- **No change to rule weights.** Confirmed turn violations do not raise rules to `required` under this decision.

## Verification

- **Replay.** Replay the 2026-12-06 audit's sessions through the judgment and the check. The judgment must name all 38 English messages after 0.88.0 and confirm none of the Korean messages that hold only code, versions, or commands. The result goes in an evidence page with the precision and recall per rule.
- **Tests.**
  - `apps/cli` turn-end tests: a turn with a confirmed violation is held once with the rule's text and the quote; the second `Stop` ends it; a judgment that times out ends the turn and records `unchecked`; a `Stop` with less than 8 seconds left makes no call and records `unchecked` (`budget`); a handler ended mid-call leaves `pending`, which a reader counts as `unchecked`; eight `Stop` hooks writing `pending` at once leave all eight entries; the next `Stop` of the session judges the oldest `unchecked` turn first.
  - A quote that is not in the message, a rule the judgment was not given, and a check that disagrees each count as no violation.
  - The adapter contract tests: Claude's `turnMessages` returns the turn's text messages from a recorded transcript, and a provider without it is judged on its last message.
  - The judgment record keeps 7 days and 4,000 entries, an entry `unchecked` for 24 hours becomes `unjudged`, and the attention items appear and clear.
  - No turn judgment writes `knowledge.rule.violation_observed`.
- **After install.** One hour of transcripts after the release is installed holds no confirmed violation of a rule judged `kept` or `violated`. The scan reports `not_judgeable` and `unchecked` counts beside it. A turn held once and put right counts as a violation that was sent back, and the scan reports it apart.

## Amendment (2026-12-06): what the implementation and its replay showed

The implementation (PR #1299) and the replay recorded in [the replay evidence](../../../evidence/quality/owner-rule-turn-judge-replay.md) changed three statements above.

- **The time left.** A served `Stop` is ended by the context server at its 20-second run limit, before Claude Code's 30-second timeout. The judgment therefore ends 3 seconds before the earlier of the two limits, which for a served hook is 17 seconds after the hook starts. It starts as the `Stop` starts and runs beside the other checks, so the time they spend does not come out of it.
- **The cost in time.** With the 23 rules of 2026-12-06, a judgment took a median of about 10 seconds and a check about 3, not the trial's 4 to 6 seconds with one rule; the fast model thinks before it answers, and the CLI offers no way to turn that off. A clean turn therefore ends about 10 seconds later. About one turn in nine ran past the time a served `Stop` leaves; it is recorded `unchecked` and judged later, as "A judgment that could not finish" describes.
- **The replay target.** The judgment named 36 of the audit's 38 English messages, and no other message, in both final runs. The other two quote Yuna's English done-when inside Korean messages. Quoted text is not the agent's own words, as "Two calls" says, so 36 with those two named is the target the replay meets.

The implementation also makes two points explicit. A judgment whose check of some violation did not finish leaves the turn `unchecked` (`check_unfinished`), so it is judged again and counted, never kept. The narrower rules a turn's consequential actions select are judged with the rules its writes selected, since `knowledge.turn.rules_checked` records writes only.
