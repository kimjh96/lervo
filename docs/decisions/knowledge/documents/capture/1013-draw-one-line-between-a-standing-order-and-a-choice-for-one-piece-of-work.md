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

Not measured yet on owner messages that no wording was chosen or judged with.

Focused tests:

- `packages/repository-knowledge/test/standing-order-line.test.ts`: the capture, cross-check, and held-review instructions carry the one text.
- `packages/repository-knowledge/test/held-capture-review.test.ts`: the held review.
- `apps/cli/test/semantic-grounding.test.ts`: the intake grounding.
