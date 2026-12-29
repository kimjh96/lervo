# ADR-0710: Close held captures a stored rule covers, or that only settle one piece of work

Status: `accepted`
Decision date: 2026-12-04
Amended by: [ADR-1013](1013-draw-one-line-between-a-standing-order-and-a-choice-for-one-piece-of-work.md) (a standing order about one subject is no work decision), [ADR-1068](1068-review-the-rules-in-force-and-end-what-is-over.md) (the review reads each rule whole)
Amends: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (held items wait until stored, dismissed, or expired)
Related: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (decision 2: a choice for one piece of work is no rule), [ADR-0604](../../semantics/0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md)

## Context

On 2026-12-04, lervo held six capture items as Lervo debt, all from 2026-12-03:

| Held item       | Reasons                                          | What it says                                                      |
| --------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| `kcap_7e04f649` | `owner_words_not_found`                          | `rule_8180771a` (keep the ADE within its design system), reworded |
| `kcap_a1c2dd7f` | `cross_check_disagreed`                          | The same, plus "enforced by CI and review"                        |
| `kcap_246fc56c` | `cross_check_disagreed`                          | The same, plus "guard audited breaches with CI checks"            |
| `kcap_76490153` | `cross_check_disagreed`, `replacement_not_named` | The title of `rule_63422dba`                                      |
| `kcap_9e3ac20a` | `cross_check_disagreed`, `replacement_not_named` | Which shadow ADE menus and sheets use                             |
| `kcap_b5b934b4` | `cross_check_disagreed`                          | The color of one mention pill, the ADR-0702 example               |

Nothing ever looks at a held item again. It leaves when it is stored, dismissed, or 30 days old. `clearHeldOwnerRule` clears one only when a stored rule has the same text, character for character, so a reworded copy of a rule stays held. Attention shows each one as Lervo debt for 30 days, though most of these need nothing, and nobody can tell which do.

ADR-0702 decision 2 stops new feature choices from becoming rules or held decisions. It does not touch the ones held before it.

## Decision

1. **One governed review judges held items against the rules in force.** After a capture cycle's owner turns, while the capture budget has room, Lervo sends up to eight held items, oldest first, in one no-capability call. The call is governed and measured like the cross-check: delegation, host admission, an unpaused provider, and usage recorded with `stage: instruction_held_review`. It counts as one assessment against the hourly, daily, and token budgets. The review reads each held item's title and statement, and the capture catalog's rules: `AGENTS.md`, `docs/instructions/**`, and the store's active owner rules. A dormant or retired rule is left out, because restating it brings it back. Each rule carries its excerpt of up to 2 KiB, as the cross-check reads a replaced rule. Past the 64 KiB text budget the catalog names an old rule by its title line only, and a title alone must never close an item as covered. The review judges meaning, never matching text. It cites items and rules by short references (ADR-0604), never by ID.

2. **Each item gets one of three verdicts.**
   - `covered`, naming one rule: that rule already requires what the item requires, over at least the same scope. An item that only adds how the rule is enforced, such as by CI checks or review, is covered: the owner's words did not confirm that part, which is why it was held, and the rule it repeats is already in force. An item that adds an obligation, a prohibition, a scope, or a specific value, such as which shadow a menu uses, is not covered.
   - `work_decision`: the item only settles how one feature, screen, document, or piece of work looks or behaves (ADR-0702 decision 2). A standing order about one subject is a rule, not this (ADR-1013).
   - `open`: anything else. When unsure, the review answers `open`. A wrong `open` leaves an item held. A wrong close loses it.

3. **A covered item or a work decision closes with a named reason.** A covered item closes with `covered_by:<rule-id>`, or `covered_by:<path>` for a repository instruction source. A work decision closes with `feature_decision_not_rule`. A closed item is no Lervo debt and leaves attention. `lervo knowledge instruction capture` lists it with its reason for 30 days, then it is removed. A closed held-rule file stays as that record, so an agent that submits the same text again gets `not_stored` with the closing reason. The item is not held or reviewed again. Storing the rule through intake still clears the record.

4. **A wrong close is never final.** `lervo knowledge instruction capture --reopen <capture-id>` brings back a closed item, from a held-rule file or from the state's `closed` list. It is held again from that moment, for another 30 days counted from `reopenedAt`, and keeps its `capturedAt`, when the owner's words were first captured. No review closes a reopened item again: whoever reopened it decided. Intake's `not_stored` answer for a closed text names this command. Invariant 10 asks for consequential effects to be cross-checked, reversible, and announced. Closing a held item changes only Lervo's own private debt, and it stores and deletes no rule. Reopening makes the close reversible, and the capture command lists every close with its reason. Two other options are left out:
   - A second independent check before each close. It would double the spend per review. The review is already a fresh no-capability session, separate from the one that held the item, and the parser rejects any answer outside the contract.
   - A separate notice per close. The capture command's `closed` list is the record, and attention's held count goes down.

5. **Nothing is reviewed twice for nothing.** An `open` item is marked with the catalog digest it was judged against. It is reviewed again only after a day, and only if the rules changed. A review that cannot run leaves every item as it was. One that fails or answers out of contract marks its items `failed`, closes none, and they are tried again after an hour.

## Consequences

- The three rewordings of `rule_8180771a` and the pill color close on the first cycle with budget, instead of standing as debt for 30 days.
- A held item that says something new stays held and stays visible. The review closes items. It never stores a rule.
- Held review spends at most one assessment per cycle, after the owner's turns, so it never delays capture of what the owner says.
- The state file gains a bounded `closed` list: 64 entries for 30 days. Held-rule files gain `reviewed` and `closed`, and at most 64 closed files are kept, each for 30 days.

## Verification

- Three rewordings of one rule, an open rule, and a held pill-color decision are reviewed in one call. The rewordings close `covered_by:<source>`, the decision closes `feature_decision_not_rule`, and the open rule stays held with `reviewed.verdict: open`. The cycle spends one assessment.
- The next cycle does not call the provider, and neither does one a day later with the same rules. Submitting a closed rule's text again does not hold it again.
- A failing review closes nothing, marks each item `failed`, and calls again only after an hour.
- A closed record is removed 30 days after it closed, and only the newest 64 closed held-rule files are kept.
- Past the 64 KiB text budget, a rule the catalog names by its title line only is offered to the review with its full excerpt.
- A reopened rule file and a reopened state entry are held again from that moment, and a later review with the same verdicts leaves both held.
- The parser rejects an item judged twice, an item left out, `covered` without a rule, a rule named for an item that is not covered, and an unknown reference or verdict.

## Rollout

1. This ADR, reviewed by Bora.
2. The review, closure, and intake behavior in one release. The six items held on lervo close or stay at the first cycle with budget after the upgrade.
