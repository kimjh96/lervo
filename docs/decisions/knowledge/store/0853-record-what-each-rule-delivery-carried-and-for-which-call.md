# ADR-0853: Record what each rule delivery carried, and for which call

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0852](0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (the cause of rule breaks, and its implementation order)
Amended by: [ADR-0941](delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (a subagent's records name no `contextStartedAt`)
Related: [ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md), [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md), [rule delivery evidence](../../../evidence/quality/owner-rule-delivery-2026-12-19.md), pli_722959722315635ec52bb34b

## Context

ADR-0852 judged rule breaks after the fact. It did not ask whether a rule reached the agent before the act it covers, in full, or whether the agent acted on it. An agent reported that tool answers name several rules by ID only, "not shown for space", and that the language rule arrives in full with every prompt and was still broken.

The [rule delivery evidence](../../../evidence/quality/owner-rule-delivery-2026-12-19.md) checks each confirmed break from 2026-12-18T00:00Z to 2026-12-19T11:15:05Z. There were 51 breaks of 6 owner rules in 49 of 965 turns.

**Cause.** The rules reach the agent before it breaks them. What is missing is a check at the act. Lervo's records cannot show either fact, because a delivery record leaves out the rules for every reply and the kind of call it answered.

- **Reach.** Reach is read since the session's last context reset: a launch prompt survives compaction, and any other delivery counts only after the last `session_start`, which empties the delivered set. 50 of the 51 broken rules were in full in the session's launch prompt before the break. Since the last reset, none reached the session only as an ID. Over the whole session, one did: the `release` rule below was named by ID for space once, 22.2 hours and 21 session starts before its break.
- **At hand.** The rules for every reply were also in the turn. The language rule was in the hook answer right before the breaking line in 27 of 27 readable breaks, and more tool calls followed the line in 26. Of the other four rules, three apply to every action and one is scoped to `release`. After the launch prompt, no hook answer in the turn named the broken rule, for 19 of the 19 readable breaks of these 21.
- **The one rule that did not reach since the last reset.** It is scoped to `release`. The agent decided the release in words and in a work record, so no release action selected the rule. The owner had ordered that release in the same turn.
- **Cut for space.** At a read, 81% of selected rules (15,717 of 19,425) were named by ID only, as ADR-0729 decided. 89% of the rules cut in the window arrived whole later in the same session before its next `session_start`, and 95.2% at any later point in the session. Since the last reset, none of the 51 breaks followed such a cut.
- **Unrecorded.** The rules for every reply are appended after the delivery record is written (`apps/cli/src/terminal-knowledge-hooks.ts:136-138`, `apps/cli/src/terminal-prompt-hook.ts:310-328`), so only transcripts show them. A `tool_call` record has no call kind. Whether the 1,841 cut rules that never arrived whole covered a later write or action is `unknown`.
- **Unchecked actions.** 220 of 1,699 action-check records (12.9%) are `failed_open`. A commit or push is checked by both the pre-tool hook and the Git hook, so records are not actions: grouped into actions (a record joins the most recent action of the same checkout and kind that is within 30 seconds and has no record from its enforcement point yet), no check finished for 64 of 1,137 (5.6%). Why each missed was not recorded, so the cause is `unknown`; ADR-0855 (pull request #1912) records it.

Repeating a rule did not stop the break, so more delivery is not the fix. The check at the next tool call, in ADR-0852 section 4, puts a rule beside the words that break it. This decision makes reach measurable, so that a break can be told apart as a rule that did not arrive or a rule that arrived and was not applied.

## Decision

- **Every rule an answer carried is recorded, with its form.** `knowledge.delivery.recorded` lists each rule the answer carried, with its form: `full`, `title`, `id` (named for space), or `counted` (deferred in a count line). The rules for every reply are recorded with the answer they end; an answer that carried nothing else is recorded only when their forms differ from the last ones recorded for the session since its last prompt or start. `selectedRuleIds`, `loadedRuleIds`, and `omittedRules` keep their meaning for older readers.
- **A tool answer records its calls.** A `tool_call` record names each kind of call it answered, once per kind: `read`, `write`, or an action as ADR-0729 classifies it. It reuses the classification the gate already makes, so a command that may write but does not read as a write is `possible_write`, not `write`. The changed files a commit is held for count as `write` ([ADR-0886](call-acts/0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md)). A record that cannot name it says `unknown`.
- **Every record names when its context was last emptied.** The session's state keeps that time, and each delivery carries it as `contextStartedAt`. The start of an emptied context is recorded even when it had nothing to give, because a compaction otherwise leaves no trace and a rule that arrived whole before it reads as still held. For a provider whose prompts are its only signal, every prompt is such a start. A later record names the same start, so a lost start record is recovered by the next delivery. Without any known start, only a launch's rules are proven; everything else is `unknown`.
- **A launch's rules are held only while its system prompt is.** Each launch replaces the system prompt, and an emptied context records again what the running launch carries. So the reach reads the `launch` records of the current context, or the earlier ones when that context has none yet. A rule counts only if no later `launch` record names it in `omittedRules` as `not_applicable`, which is how a relaunch says it dropped the rule ([ADR-0728](0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md#hooks-in-a-session-whose-launch-carried-the-block)). A record written before 2026-12-25 does not say so; for a relaunch inside one context, those records can still overstate reach.
- **The rule report counts reach before the act.** Per agent and day, it counts the turns that wrote and whether every rule their writes select had arrived whole, from `knowledge.turn.rules_checked`; ADR-0855's section counts the actions. A check that did not finish counts as not proven. It also counts the recorded deliveries by kind of call, so rules carried by a call not known to write or act are visible with their denominator, which is recorded deliveries and not all calls. Each confirmed break shows the form in which its rule last reached the session before the act, or `unknown` when no record covers it.

No rule is delivered more often or in a new place.

ADR-0852's implementation order gains this decision in its step 2, with sections 5 and 7.

## Rejected alternatives

- **Send every rule whole at every call, or drop the ID form.** Since the last reset, no break followed a rule cut to an ID. The one break whose rule was cut earlier in the session was of a rule that no action selected. Meanwhile the language rule broke 29 times while it ended every answer. More text in every answer costs time against the 200 ms hook target and stops no break.
- **Widen a rule's scope to the words that decide its action.** That fits one case, in which the owner had ordered the act. The judge already reads the turn's words.
- **Infer the rules for every reply from the rule set at read time.** The set changes between versions, so an inferred record could claim a rule that the answer never carried. The record is written from the answer that was sent.

## Consequences

- Each delivery record grows by the rules for every reply, its kinds of call, and the context's start. All need event schema 31; below it a delivery is recorded without them and reads as `unknown`.
- Every emptied start now has a `session_start` record, so counts per `session_start` from before schema 31 have a smaller denominator and do not compare directly.
- If an emptied start's record is lost, a break before the session's next recorded delivery can still read an earlier whole rule as held.
- Recording every tool answer that only ends with the rules for every reply would add about 8,000 records a day for the room agents, against 567 to 3,975 delivery records a day in December 2026. Recording changed forms only keeps the fact and drops the repeats.
- Some answers still leave no forms: the separate every-reply hook, a denial that sends a break back, a push check's denial, and an answer past its deadline.
- The rule report can show, per break, whether the rule reached the session before the act, and in which form.
- `failed_open` actions become a counted part of reach, next to the hook time measured under `pli_22a1946f`.
- The knowledge delivery specification and the rule report contract change with the implementation.

## Verification

Measured on this Mac over the first full UTC day after a release with this decision is installed. Denominators are all turns of the room agents and all hook answers of `prj_ab094111596346d7`. Anything not measured is `unknown`.

- Every prompt and tool answer that carried a rule has a record that lists it with its form, except the answers named under Consequences.
- For the writing turns and the actions of the day: the share whose selected rules arrived whole before them, with unfinished checks counted apart.
- The deliveries at possible writes and reads that carried rules, over all recorded tool call deliveries.
- Each confirmed break of the day shows its rule's last form before the act.
- The `failed_open` share of checked actions, beside the hook time.
- **Tests.**
  - A prompt answer and a tool answer record the rules for every reply they end, with their forms.
  - A rule named for space is recorded as `id`, and one in a count line as `counted`.
  - A tool answer records its call kind, or `unknown`.
  - A compaction whose start gives nothing is recorded, and a rule that arrived whole before it does not count as held after it, with and without a launch prompt.
  - A command with more calls than a record may name keeps its record.
  - A break whose session has no delivery record shows `unknown`, never `full`.
