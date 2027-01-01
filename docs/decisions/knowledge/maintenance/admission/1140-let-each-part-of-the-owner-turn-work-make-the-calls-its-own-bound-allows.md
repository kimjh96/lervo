# ADR-1140: Let each part of the owner-turn work make the calls its own bound allows

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md) (the owner-turn work of a turn no longer shares one call), [ADR-0733](../../store/0733-place-a-new-owner-rule-outside-the-foreground-share.md), [ADR-0745](../../store/turn-judgment/0745-judge-unchecked-turns-while-turns-run.md), [ADR-0769](../../store/0769-place-an-owner-rules-enforcement-outside-the-foreground-share.md), and [ADR-0787](0787-assess-owner-turns-outside-the-foreground-share.md) (no owner-turn call needs a place outside that shared call, because there is none), [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (owner-turn work no longer keeps one call of its own; that the slot runs out, not the provider, still holds), [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (a part that began in time may start calls after the 20 minutes)
Amended by: [ADR-1144](../../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md) (practice learning is gone, so it shares no call)
Related: [ADR-1068](../../documents/capture/1068-review-the-rules-in-force-and-end-what-is-over.md) (the rule review and its four calls), [ADR-1129](1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (each part is a step with a wait), `pli_e9825446`

## Context

ADR-0881 gave the owner-turn work of a resident turn one provider call, for all its parts together. The parts run in one order, so the first with something to ask took the call. The scope of owner rules comes before the review of the rules in force.

The review was installed on 2026-12-29 with CLI 0.111.0. On 2026-12-30T09:15Z it had never surveyed the rules of `lervo` or `axli`, the two repositories with the most rules. Their records said `"survey": null`, and no rule had been ended by Lervo in either.

- The host log holds five turns of the two repositories that reached the review: one in `lervo` and four in `axli`, from 2026-12-29T06:49Z to 2026-12-30T07:22Z.
- In each of the five, the scope step had just made a call. Its own record, or the usage event of the call, carries a time inside the turn: 06:49:55Z in `lervo`, and 06:28:34Z, 07:19:16Z, 07:55:42Z, and 07:10:58Z the next day in `axli`.
- Before that, 40 turns of the two repositories said which calls they had put off, from 2026-12-27T23:41Z to 2026-12-29T00:13Z. In 37 the scope step itself had put off its next call because the one was spent.

So the review waited until no rule of the repository lacked a scope. The rise of agents' memory, which asks last, was put off the same way in 5 of the 40.

The bound of the review, four calls in a cycle (ADR-1068), and the bound of the scope step, four rules in a cycle, could never be reached. The step also counted as one that had run, so ADR-1129 does not bring it forward.

## Decision

**The owner-turn work has no call that its parts share. Each part makes the calls its own bound allows.** Every part already had such a bound, and the one-shot worker, which never had the shared call, already ran by them:

| Part of the owner-turn work  | Its bound in one turn                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| capture of the owner's words | 4 assessments, each with the checks its settlement asks for; 2 cited rules; 1 review of held rules |
| scope of owner rules         | 4 rules, each a proposal and its check                                                             |
| enforcement of owner rules   | 1 rule, a proposal and its check                                                                   |
| review of the rules in force | no further question once 4 calls have run                                                          |
| judgment of unchecked turns  | no further turn after 5 minutes; 3 judgment calls for each turn judged (ADR-0745)                  |
| rise of agents' memory       | once in 6 hours, a proposal and its check for each group                                           |

What stays:

- **The steps after it.** Practice learning, change review, convergence, and document upkeep share the turn's one call as before, with the bounds of ADR-0978 and ADR-1025. No owner-turn call is taken from it.
- **Admission.** Each call still asks the host: one background call at a time while a turn runs, the order of the classes, provider pauses, and the call ceiling.
- **The turn.** After 10 minutes of a contended hold no further step begins (ADR-0982).

`knowledge_turn_quantum_spent` is no longer a reason for which an owner-turn call is put off. A log line of an earlier build can hold it.

### Alternatives rejected

- **Bring the review forward when its call was refused.** The parts would take turns with one call. A survey that names 20 pairs would then take more than 20 turns, and `lervo` had 13 on 2026-12-29.
- **Move the review before the scope step.** The step that comes second would starve instead.
- **One call for each part.** A rule's scope needs two calls, and a survey is only the start of a review. The bounds the parts have say what one piece of their work takes.
- **A larger shared number.** The first part with a backlog would still take it.

## Consequences

- A backlog ends in fewer turns. The number of calls it takes is the same, because a part asks only about what is due.
- A turn with a backlog holds the slot longer. The scope step took a median of 10.8 seconds in 51 turns of `axli`, with at most one shared call in each. Four rules therefore take a minute or two there. How long a turn with a full review takes is not measured.
- The bound of 10 minutes is asked between parts, never inside one. A scope step that starts just before it and whose 8 calls each run to their limit of 2 minutes ends about 26 minutes into the turn, past the 20 minutes of ADR-0982, and an upgrade that waits for the turn waits as long. This is computed from the bounds and has not been seen.
- A call that is cut because the resident stops or loses its lease is put off (`knowledge_cancelled`), not failed. The review then asks nothing more in that turn and asks the same question in the next. Before, each question left was asked into the cut turn and marked failed, which held it back for 6 hours.
- A call is still put off while a turn runs and another class waits for the share. How often that happens to the review on an installed CLI is unknown.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-own-call.test.ts`: with the resident's bounds, one part of the owner-turn work asks for three calls in every turn. All three run in the first turn. On a quiet host all run in every turn, and while a turn runs only the order of the share puts one off. Convergence reaches currency and makes at most one call in a turn. Before this change the second call was refused.
- `packages/repository-knowledge-runtime/test/governed-placement-call.test.ts`: the reasons for which a call is put off.
- `apps/cli/test/knowledge-rule-scope-governed-placement.test.ts`: a rule that is being placed and an older one are both asked about in one cycle.
- Not measured yet on an installed CLI. In `lervo` and `axli`, read when the rules were last surveyed, what the review ended, and how many rules of the audit of ADR-1068 are still delivered whole. Before: no survey and nothing ended in either.
