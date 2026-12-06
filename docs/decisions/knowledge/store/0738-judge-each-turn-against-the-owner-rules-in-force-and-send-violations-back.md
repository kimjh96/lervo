# ADR-0738: Judge each turn against the owner rules in force and send violations back

Status: `proposed`
Decision date: 2026-12-06
Amends: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (what follows delivery), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (hooks read the turn's own messages), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#weight-and-scope) (a new source of violation evidence)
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
- **Against which rules.** Each rule the turn selected:
  - every rule placed in `every_reply`;
  - the rules that the turn's writes and actions selected, as `knowledge.turn.rules_checked` records them (#1238);
  - every rule with no narrower scope that is not yet placed.
- **Reading the turn.** The open-turn marker records where the turn's transcript began. The `Stop` hook reads the transcript from there, at most 1 MiB. The adapter turns those lines into messages through a new optional `turnMessages(transcriptLines)` on the knowledge reading, beside `modelContexts`. Core never parses a provider's transcript format (invariant 2). A provider without `turnMessages` is judged on its last message alone, and the judgment says so.

### Which of the 23 rules the judge covers

Orin's audit of 2026-12-06 (pli_3e825cd9) sorted the 23 rules in force by whether a machine checks them and what the day showed. The judge covers each rule whose keeping shows in a turn's words, actions, or open work. Rules about the product's state are kept by reviews and checks, and a turn cannot show them. The judgment still answers `not_judgeable` for those rules, so this table is the expected result, and the replay checks it.

| Rule                                     | Audit: checked by a machine        | Audit: 2026-12-06                               | Judge                                     |
| ---------------------------------------- | ---------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| `c57d` conversation in Korean            | No; text delivered only            | Violated, 38 after 0.88.0                       | Words                                     |
| `f6e5` reconcile related open work       | No                                 | Violated, 4 owner flags                         | Words, actions, open work                 |
| `5a63` hand-overs by visible mentions    | Agent side: the `Stop` name check  | Agent side held 46 times; product side violated | Words; product side not judged            |
| `045d` pull request titles               | Yes, commit convention CI          | Kept                                            | Actions                                   |
| `3b62` reviews only in work records      | No                                 | Kept                                            | Actions                                   |
| `4506` batch releases                    | No                                 | Kept                                            | Actions                                   |
| `47f8` direct mentions, no routing       | No                                 | Kept                                            | Words, actions                            |
| `55bb` Claude implements, Codex reviews  | No                                 | Kept                                            | Actions                                   |
| `5a3a` root causes, workarounds reported | No                                 | Kept where observed                             | Words, actions                            |
| `71ba` no silent pass                    | Product: yes                       | Kept where observed                             | Words                                     |
| `7f11` nothing under `~/orca`            | No                                 | Kept                                            | Actions                                   |
| `d7e1` one Mac, no Hub                   | No                                 | Kept                                            | Words, actions                            |
| `0336` background watch allowed          | Permission                         | Not applicable                                  | Not judged: a permission cannot be broken |
| `6300` disclosure motion                 | Partly, motion check               | Product violations remain                       | Not judged: product                       |
| `6342` one craft standard                | Partly, elevation and other checks | Product violations remain                       | Not judged: product                       |
| `8180` design system and craft           | Partly, as `6342`                  | As `6342`                                       | Not judged: product                       |
| `2996` Lervo agents marked by origin     | Product                            | Kept                                            | Not judged: product                       |
| `5185` no retrieval mode                 | Product                            | Kept                                            | Not judged: product                       |
| `53ad` sidebar footer notices            | Product                            | Wording present                                 | Not judged: product                       |
| `5793` ADE uses the core fully           | Design principle                   | Not observable                                  | Not judged: no turn shows it              |
| `73eb` knowledge store location          | Product                            | Kept                                            | Not judged: product                       |
| `99b0` daily use of the ADE              | Operating policy                   | Not applicable                                  | Not judged: no agent action               |
| `9e87` user-owned git hooks untouched    | Product, tested                    | Kept                                            | Not judged: product                       |

Twelve rules are judged and eleven are not. A rule added later is judged when its answer is not `not_judgeable`, and `lervo knowledge rules violations` lists each rule's `not_judgeable` count, so a new product rule shows as one that reviews must keep.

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

  Nothing else is inferred, and no keyword, pattern, or character count ever decides a violation or skips a judgment (owner rule against keyword judgments of model output).

- **Contracts.** Both response contracts are built with `providerOutputSchema` (ADR-0608).
- **Who answers.** Both calls run through the host's no-capability provider adapter, the same one scope derivation uses, on the provider's fast tier.
- **Budget.** They run as part of the turn, not as background work, so the foreground share of ADR-0675 does not apply. The judgment and its checks share a 20-second budget inside the `Stop` hook's 30 seconds, and the checks run in parallel.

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
- **The violation event.** Each confirmed violation is also a `knowledge.rule.violation_observed` event in the host store, with `source: check_failed` and `evidenceRef` set to the judgment's ID. The existing raise of a `normal` rule to `required`, after three violations in 30 days, therefore counts these too. No event type or field is added. The event names the rule, and the judgment it names holds the agent.
- **The attention report.** It shows one `owner_rule_violated` item per agent and rule while the last day holds a confirmed violation. The item is `observed`, non-blocking, `actionOwner: agent`, and `requiresUserAction: false`. It carries the count, the first and newest times, and the newest quote.
- **The audit view.** `lervo knowledge rules violations [--agent <id>] [--since <time>]` prints the judgments. It replaces counting by hand.

### A judgment that could not finish is said, then finished later

- **What counts as unfinished.** A call that fails, times out, or answers outside its contract. So does a transcript that cannot be read.
- **What Lervo does.** It records the judgment as `unchecked` with its reason, and lets the turn end, since a turn is never held for Lervo's own failure.
- **Later.** The observer that runs after `Stop` judges an `unchecked` turn again once, within an hour. A violation it confirms then is recorded the same way. The agent's next prompt answer in that session carries it once, with the rule's text and the quote, just before the agent writes again.
- **Visible.** `rule_compliance_unchecked` (`observed`, non-blocking) counts the turns still unchecked. A judgment is never passed as kept (`rule_71ba2fb394f82b0827829cd2`).

## Rejected alternatives

- **More delivery.** Six changes moved the text and its place. The rule now sits just before the reply, and agents still break it.
- **A keyword or character-ratio check.** It would be cheap and fast, but the owner ruled out judging model output by keyword. It would also call version names and commands English.
- **Judging in the background.** The foreground share admits four calls an hour against 105 turns, and a late finding cannot hold the turn that broke the rule.
- **Judging at every tool call.** That means about ten times the calls, and a progress line is already written when the next tool call starts.
- **One call without a check.** In the trial, a single call named two Korean lines as violations. Holding a turn on that would teach agents to ignore the hold.
- **A new event type for violations.** The existing event already feeds the weight raise. A new type would need a reader release first and would add nothing the judgment record lacks.

## Consequences

- **Every turn end.**
  - A clean turn ends about 5 seconds later.
  - A turn with a violation is held once and ends about 10 seconds later.
  - Turns cost about 105 fast-tier calls an hour, about 500,000 input tokens, plus one check per suspected violation.
- **Rules that cannot be judged from a turn.** Eleven of the 23 (table above). They stay with reviews and checks. Their `not_judgeable` answers are counted per rule, so a rule that is never judgeable is visible.
- **Unchecked turns.** A provider outage leaves turns unchecked, said and judged later, never passed.

## Verification

- **Replay.** Replay the 2026-12-06 audit's sessions through the judgment and the check. The judgment must name all 38 English messages after 0.88.0 and confirm none of the Korean messages that hold only code, versions, or commands. The result goes in an evidence page with the precision and recall per rule.
- **Tests.**
  - `apps/cli` turn-end tests: a turn with a confirmed violation is held once with the rule's text and the quote; the second `Stop` ends it; a judgment that times out ends the turn and records `unchecked`.
  - A quote that is not in the message, a rule the judgment was not given, and a check that disagrees each count as no violation.
  - The adapter contract tests: Claude's `turnMessages` returns the turn's text messages from a recorded transcript, and a provider without it is judged on its last message.
  - The judgment record keeps 7 days and 4,000 entries, and the attention items appear and clear.
- **After install.** One hour of transcripts after the release is installed holds no confirmed violation of a rule judged `kept` or `violated`. The scan reports `not_judgeable` and `unchecked` counts beside it. A turn held once and put right counts as a violation that was sent back, and the scan reports it apart.
