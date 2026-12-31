# ADR-0769: Place an owner rule's enforcement outside the foreground share

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-1140](../maintenance/admission/1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (the worker turn has no call that its owner-turn work shares, so no call of this decision stands outside one), [ADR-1155](../maintenance/admission/1155-spend-no-attempt-of-a-rule-whose-enforcement-call-was-cut.md) (a call cut by the resident's stop gives the attempt back)
Amends: [ADR-0733](0733-place-a-new-owner-rule-outside-the-foreground-share.md) (what a placement call is), [ADR-0743](0743-give-every-owner-rule-an-enforcement-point.md) (rules with no profile are placed by the resident), [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (a rule text's first enforcement proposal and check skip the share's spacing and record no share grant), [knowledge delivery](../../../specifications/knowledge/knowledge-store/delivery.md) (Placed by the resident)

## Context

ADR-0743 has the knowledge resident derive, one rule per cycle, the enforcement profile of each owner rule that has none. Its two calls went through the foreground share of [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md): one background call per 15 minutes while a turn runs, and none while another is in flight. A call held back before it ran spent no attempt and recorded nothing, so the next cycle chose the same rule again: due rules were ordered by kind, then by the time of their last failed derivation, then by rule ID.

On 2026-12-08 the product owner opened pli_2e597b58: two rules in force, `rule_efd6b53f484b0a4940ec9cda` and `rule_f4d0bad654ae6e10c2acbfc3`, still had no profile. At about 02:20 UTC the host's knowledge log held 96 cycle results for the enforcement step. 71 were `waiting` on `rule_efd6…`, and 67 of those cycles reported `knowledge_foreground_yield` for background work. Team turns ran all day, so the share was always spent or in use. Because the held-back rule sorted first by ID every cycle, `rule_f4d0…` never got a call.

## Decision

- **A text's first derivation is a placement.** The enforcement proposal and check of an owner rule text that no derivation has run on are admitted as `owner_rule_placement` calls, on ADR-0733's terms. They skip the share's spacing, record no share grant, and do not spend the worker turn's provider call. They still run one call at a time while a turn runs, and they wait while the provider is paused.
- **The bound is the text.** The cycle records the attempt before its first call, and the same text then waits a day unless the derivation stores a profile or gives the attempt back. Only a call held back before it ran, or a proposal kept for its check, gives it back. A derivation whose call threw, whose profile could not be stored, or whose result could not be recorded therefore still waits a day, and so does a kept proposal whose check may have run. When the attempt cannot be recorded, the cycle makes no call and reports `not_placed` with `attempt_unrecorded`. A text therefore gets at most two placement calls, and a retry takes the share like any background call. A restated rule is a new text and is placed again.
- **A rule held back goes behind.** The host-private attempt record keeps `waited`, per rule: the content hash and time its call was last held back before it ran. A rule held back on its current text goes behind every rule that was not, and among those held back, the one held back longest ago goes first. The previous order applies among the rest. `waited` is cleared once a derivation runs to its end. Privacy: only the rule ID, a content hash, and a time. Failure meaning: a record that cannot be read, or one written before `waited`, reads as no rule held back, which costs one rule a turn at most.

## Rejected alternatives

- **Record the attempt after the derivation, as the cycle first did.** When storing the profile or recording the result threw, nothing recorded the attempt, so the text stayed a first derivation and was placed again every cycle, beside a running turn and with no share to slow it. A review reproduced six calls in three cycles with the profile store failing.

- **Spend an attempt on a call held back before it ran.** The rule would then wait a day for a call it never made, and the owner would see `no_profile` for a day without cause.
- **Keep enforcement on the share and only rotate.** Rotation stops one rule from holding back the others, but while turns run all day each rule still waits for a share that capture and convergence also need. A rule just stated is what the owner waits on, as ADR-0733 decided for scope.

## Consequences

- Each owner rule text costs up to two more background calls beside a running turn for its enforcement, as it does for its scope.
- Twenty-five rules in force and two with no profile mean two texts to place now. Afterwards, only new or restated texts are placed.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-rule-enforcement-governed-placement.test.ts`: while a turn runs and the turn's call is spent, the resident's own cycle sends a rule's first proposal and check to admission as placements and stores the profile.
- `apps/cli/test/knowledge-store-writers.test.ts`: a text's first derivation asks on placement terms and a retry after a day through the share. A rule whose calls keep being held back gives the other rule its turn, the rule held back longest ago goes next, and a restated text goes before a rule that waited on an earlier text. A held-back check records `waited`, a derivation that ran clears it, and a call that threw spends the attempt. A text never derived goes before a kept proposal whose check was held back.
- `packages/repository-knowledge-runtime/test/knowledge-rule-enforcement-cycle-failures.test.ts`: a derivation whose profile store write or result write throws waits a day and makes no call meanwhile; an attempt that cannot be recorded makes no call; a kept proposal whose check throws keeps the proposal and its `waited` and waits a day; a kept proposal whose check ran and placed nothing is dropped. Nine mutants of the cycle's ordering, attempt record, and day wait each fail one of these tests.
