# ADR-1155: Spend no attempt of a rule whose enforcement call was cut

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0769](../../store/0769-place-an-owner-rules-enforcement-outside-the-foreground-share.md) (which calls give the attempt back, and how many placement calls one text can get)
Related: [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (a call cut by the resident's stop is put off, not failed), `pli_0f80a8fe5db244a91d4177b4`

## Context

Since ADR-1140, a governed call that is cut because the resident stops or loses its lease comes back as put off, with the reason `knowledge_cancelled` and the mark that it ran. The enforcement step read every put-off call that ran as a derivation without an answer. A stop during one of a rule's two calls therefore spent the rule's attempt. The rule stayed without an enforcement profile for a day, and a proposal kept for its check was dropped.

A reviewer found this by reading the code. How often it happened on an installed CLI is not measured.

Three other callers still asked whether the resident had stopped after a call came back as failed. A cut call no longer comes back as failed. Those branches were left with one case: a call that failed by itself, followed by a stop while its place on the host was given back. They threw that failure away as if the stop had caused it.

## Decision

- **A cut call gives the attempt back.** A cut proposal leaves the rule waiting. A cut check keeps the proposal, and the next cycle asks only for the check. The rule goes behind the rules that were not held back, as after any call that was held back.
- **A call that ran and met an unavailable provider still spends the attempt**, as ADR-0769 decided.
- **The bound per text is two placement calls, and one more for each stop that cuts one.** A cycle is cut when the resident stops, or when this host loses the ownership of the repository's knowledge. It makes no further call, so the resident must start again, or the host must own the knowledge again, before the next one.
- **The three branches are removed**: in the check of agents' memory against the owner rules, in the judgment of a lesson's ground, and in the comparison of decision records. Each takes a cut call as put off and ends its pass. A call that failed by itself before the stop now counts as failed.

## Rejected alternatives

- **Report a cut call as one that never ran.** The call was sent and its tokens may be spent. The count of a rule's scope placement calls (ADR-0733) relies on that mark, and it still counts a cut call.

## Consequences

- A resident killed without the time to finish its cycle still leaves the attempt spent, because the attempt is recorded before the first call. That rule waits a day.
- The scope step still counts a cut call as one of a rule text's two placement calls. After a cut, the check of a new rule's scope can therefore wait for the foreground share, which can take many cycles while turns run. The proposal is kept, and it was so before this change.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-rule-enforcement-cut-call.test.ts` runs the resident's own cycle and ends the provider process while a call runs. A cut proposal and a cut check leave no attempt, a proposal kept before stays kept when its check is cut again, and the next cycle stores the profile. The first two fail on the code before this change. A call that met an unavailable provider still spends the attempt.
