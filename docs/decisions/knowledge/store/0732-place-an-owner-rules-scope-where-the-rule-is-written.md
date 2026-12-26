# ADR-0732: Place an owner rule's scope where the rule is written

Status: `accepted`
Decision date: 2026-12-06
Amended by: [ADR-0733](0733-place-a-new-owner-rule-outside-the-foreground-share.md) (a captured rule's wait), [ADR-0994](call-acts/0994-let-the-derive-command-decide-a-scope-lervo-took-back.md) (`rules derive` on a scope Lervo took back)
Amends: [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (who derives a rule's scope, and when), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (one derivation, placed where the rule is written), [durable-instruction intake](../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md) (the `scope` result)
Related: [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [resident cycle cost](../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/cycle-cost.md)

## Context

The product owner's report for pli_7ec853f7 (Yuna, quoted): "a new or changed owner rule waits for the background knowledge resident before it is placed in every_reply, so when it takes effect is unknown. Place it at intake"

Only the resident's scope cycle derived a scope, after the rule was already stored. While a foreground turn runs, the host admits one background provider call per 15 minutes across all repositories ([ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)), and the cycle stops at the first deferred call. After 0.87.0 was installed on 2026-12-06, the cycle derived 3 of the 18 due rules (store versions 594 to 596, 05:21Z to 05:28Z) and then reported `waiting: 15` in every later cycle. A rule an agent recorded for the owner could wait hours to be placed, and nothing said when.

## Decision

- **Intake places it.** `lervo knowledge instruction intake` derives the scope of the rule it stores, with the same proposal and independent check, through its own foreground provider calls, as it grounds and checks the rule. It derives only when the command applies the rule itself; on a host that leaves the apply to another host's resident, it makes no call. Both calls use the `background` model route that the resident uses, so a decision is the same derivation wherever it runs. The rule's text and its scope are published in one store version, so a session sees the rule placed from its first version. The one exception is a resident cycle that applies the stored candidate in the moment before intake does; intake then reports the scope as not placed (`not_applied`), and the resident derives it. Intake derives only when the stored text names no scope of its own and has no current decision: a new text, a decision under the old reach, or a stale one. The owner stating the same text again keeps the decision it has, as before.
- **An unsure derivation at intake** is stored as the resident stores one: the rule keeps the scope its text names, is in the session block and in ADR-0719's delivery, and does not ride at the end of each prompt and tool answer. Intake prints the reasons, and the resident derives it again on the usual terms. Intake applies no second standard: a lower bar at intake would let a rule into every reply that the resident would have left out.
- **A call that does not answer** never holds the rule back. The rule is stored without a decision, intake says that its scope is not placed and why, and `lervo knowledge rules show` shows no decision. The resident derives it as a rule never derived: after a held proposal's check and stale scopes, and ahead of decisions under the old reach and retries. Lervo never reports a scope it did not decide.
- **Captured rules.** The resident applies the rules capture and intake stored before its scope cycle, not after it, so a captured rule waits for no extra cycle once it is stored. Its derivation still needs two background calls, the proposal and its check, while [ADR-0675](../maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md) admits one background call per 15 minutes beside a running turn, and capture spends the first. [ADR-0733](0733-place-a-new-owner-rule-outside-the-foreground-share.md) removes that wait: a new rule text's two calls skip the share's spacing. Until the scope is placed, the rule applies to every action, and `lervo knowledge rules derive` places it at once.
- **Rules already stored.** `lervo knowledge rules derive <rule-id> --provider <codex|claude>` runs the same derivation now, in the foreground, and publishes it as the resident would. It derives only a rule the resident would derive now, retry waits included. For any other rule it changes nothing and says why, so it never draws the same judgment again on the same inputs. A decision the store drops because the rule's text changed during the calls is reported as not placed, with exit status 1, never as placed.
- **No rule goes first** still holds for the order of the resident's cycle.
- **Cost.** An intake of a new text makes one or two more provider calls, at most 180 seconds each, while the agent waits for the command.

## Rejected alternatives

- **Put language rules first in the resident's order.** Which rule is about language is meaning, judged only by the derivation ([ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md), "No rule goes first"), and it would leave every other rule waiting.
- **A lower bar at intake.** Accepting a proposal without its check, or with low confidence, would let a rule into every reply that the resident would have left out.

## Consequences

- A rule recorded through intake is placed when the command returns. A captured one is placed in the resident cycle that captures it, under ADR-0733.
- An old decision is re-derived by the resident, or at once with `lervo knowledge rules derive`.
- The apply of stored owner rules is measured as `owner_turns/owner_rules`, inside the owner-turn work.

## Verification

- `packages/repository-knowledge-runtime` placement tests: an owner write with a decision for its text publishes the text and the decision in one version; a decision for another text is left out; a rule whose text names its scope is never derived; a restatement of a decided text makes no call; an unanswered call stores the rule without a decision.
- `apps/cli` intake tests: intake prints the placement and stores the rule placed in `every_reply` without a resident cycle; an unsure derivation prints its reasons. `lervo knowledge rules derive` places a rule due under the old reach and changes nothing for a rule that is not due.
- The resident applies a captured rule before its scope cycle (`packages/repository-knowledge-runtime` owner-turn work test). With every call deferred, the applied rule is stored with no decision and the cycle reports it as waiting (`apps/cli` placement test).
- `lervo knowledge rules derive` on a rule whose text changes during its check exits 1 with `not_placed` (`rule_changed`), and the store holds no decision (`apps/cli` placement test).
- The apply is measured as `owner_turns/owner_rules` (`packages/repository-knowledge-runtime` upgrade-yield test).
