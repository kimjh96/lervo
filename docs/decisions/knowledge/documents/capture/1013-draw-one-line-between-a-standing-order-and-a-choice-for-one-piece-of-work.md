# ADR-1013: Draw one line between a standing order and a choice for one piece of work

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (decision 2: what agents must do each time is a rule, also about one subject), [ADR-0710](0710-close-held-captures-a-stored-rule-covers-or-that-only-settle-one-piece-of-work.md) (decision 2: `work_decision` leaves such an order out), [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) (decision 5: every instruction carries one text for this line)
Related: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (background capture), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (a captured decision is stored as a repository-wide rule), [ADR-0954](0954-give-background-capture-what-the-owner-said-before-the-exchange.md) (what background capture reads)

## Context

ADR-0953 says that a lasting order about one subject is a rule. ADR-0702 says that a choice about how one feature or screen looks or behaves is not. Both can seem to fit an order such as "on this screen, always do X".

Four instructions decide on that line: the intake grounding, the background capture, the cross-check, and the review of held items. Each described it in its own words. One of them could refuse what another was told to write. In the scenes of ADR-0953, refusals of orders about one subject rose from 12 to 18 of 48.

## Decision

1. **What decides is whether the order comes up again.** What agents must do or avoid each time some work comes up is a rule, even when it is about one subject. A forbidden way of doing that work is such a rule too.
2. **A choice that is finished once the thing is made is no rule.** How one feature, screen, document, or piece of work looks or behaves belongs to that work's record, spec, and code. Saying it as an order does not change this.
3. **One text carries the line.** `STANDING_ORDER_LINE` in `packages/repository-knowledge/src/standing-order-line.ts` states it once. The four instructions include that text and add only what they do with it:
   - Grounding and background capture answer `none` for such a choice.
   - The cross-check disagrees with `feature_decision_not_rule`.
   - The held review answers `work_decision`.

## Options left out

- **Examples of real messages in the instructions.** They would settle those messages and not the general line.
- **A third class for an order about one subject.** The rule already names its subject, so nothing would treat the new class differently.

## States, privacy, and failure meaning

No state, reason, event, or field is new. `feature_decision_not_rule` and `work_decision` keep their names and meaning, and a standing order about one subject is now left out of both by name. No model call is added.

## Consequences

- The provider instruction of background capture is 8,191 of at most 8,192 characters. The next addition there has to shorten something.
- Rules already stored and items already settled are not judged again.
- A model still reads the line, so one message can be read differently in two runs.

## Verification

The old and the new instructions read the same owner messages, which no wording had been chosen or judged with. The messages came from older sessions of four repositories. Two blind gradings sorted them before any run, and only messages both gradings agreed on count: 60 standing orders (the lowest message hashes) and all 58 choices for one piece of work. The gradings disagreed on 32 messages, which are left out as unknown. Each message ran three times on each route, with no failed answer in 708 runs a side.

| Messages and route          | Outcome                        | Before | After | Difference, 95% interval |
| --------------------------- | ------------------------------ | -----: | ----: | ------------------------ |
| Standing orders, intake     | not registered, of 180         |     65 |    53 | -13.3 to -0.6 points     |
| Standing orders, intake     | of these, refused by the check |     20 |     6 | not computed             |
| Standing orders, background | not registered, of 180         |     42 |    33 | -12.8 to 2.2 points      |
| Standing orders, background | of these, refused by the check |     16 |    17 | not computed             |
| Choices, intake             | became a rule, of 174          |     19 |     3 | -16.7 to -2.9 points     |
| Choices, background         | became a rule, of 174          |     31 |     6 | -22.4 to -7.5 points     |

What this does not show:

- The background gain for standing orders may be chance, because its interval includes zero. Refusals there went from 16 to 17, while orders read as no rule fell from 26 to 16.
- 53 of 180 and 33 of 180 readings of a standing order still end without a rule.
- The runs called the instructions and the product's settling step from a checkout. No installed build is measured yet.
- An earlier set chose the wording. Its first background counts are void, because the test driver counted a captured decision as no rule while the product stores it as one. The corrected rerun on that set gave 36 to 21 of 126 standing orders not registered, and 9 to 6 of 21 choices registered.
- On the part of that set used to choose the wording, intake left 8, then 10 of 42 standing orders unregistered. On its other part it was 27 of 84 both times.

Focused tests:

- `packages/repository-knowledge/test/standing-order-line.test.ts`: the capture, cross-check, and held-review instructions carry the one text.
- `packages/repository-knowledge/test/held-capture-review.test.ts`: the held review.
- `apps/cli/test/semantic-grounding.test.ts`: the intake grounding.
