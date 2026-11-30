# Rule lifecycle

Status: `active`
As of: 2026-11-30

This page defines how an owner rule in [the knowledge store](../knowledge-store.md) enters, is used, and is consolidated, for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md#rule-lifecycle). [Events](events.md#rule-lifecycle) records each transition. Until the store migration applies to a repository, [durable instruction intake](../../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md) applies there. A generated rule is deleted there only when a newer rule declares that it replaces it and names its rule ID. A listed rule the newer rule does not name stays, and the learned notice reports it as kept.

## Sorting at intake

Capture sorts each owner statement into one of three kinds before anything is stored:

- A standing rule governs later work, such as "the header never covers a part." It enters the lifecycle below.
- A task instruction governs only the current work. It becomes a completion criterion of that work's plan item, never a rule.
- A decision settles a choice, such as "we take option A." It is kept as a decision record and is never delivered as a rule. Decisions a product owner makes under the owner's delegation are recorded as decisions with the delegating rule named, apart from the owner's own rules. axli holds 21 such decisions.

A statement that says the same thing as an active rule is merged into that rule: the rule's text keeps its meaning, and the statement is added to the rule's sources. When capture cannot tell which kind a statement is, the statement is stored as a `proposed` rule. Attention then asks the owner one line: rule, task instruction, or decision. Nothing waits for that answer.

## Weight and scope

Every active rule has a weight and a scope. A new rule starts as `normal`. Only the owner makes a rule `required`, by stating it so or by answering a proposal, because a `required` rule can hold an agent's work and Lervo never builds such a gate on its own judgment.

- `required`: breaking it makes the result wrong. A check or a completion criterion enforces it, using the acknowledgement gate of [delivery](delivery.md).
- `normal`: delivered when the work matches its scope.
- `reference`: delivered only when an agent asks, through `lervo knowledge rules show` or a query.

Scope names paths, roles, and phases (`design`, `implementation`, `review`). Delivery selects by scope, so a turn receives the rules for its own work. A rule with no narrower scope applies everywhere.

## States

Each state is a field of the rule item in the store. A state change is a store write, so it gets a version, and a transition always leaves an event.

| State        | Required fields                                                                                       | Enters when                                                                                                                                                                                      | Leaves when                                                                                                                                                                                                  | The owner sees                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `proposed`   | `ruleId`, `text`, `sources`, `proposedBecause` (`kind_unclear`, `imported`, or `weight_unclear`)      | Capture cannot sort a statement, or a rule is imported from another repository or from provider memory.                                                                                          | The owner answers, which makes it `active` or turns it into a decision or task instruction. It never expires: an unanswered proposal stays `proposed`, and its attention line stays until the owner answers. | One attention line per proposal, and the proposal in `lervo knowledge rules show --proposed`. It is delivered only as "proposed, not in effect." |
| `active`     | `ruleId`, `text`, `sources`, `weight`, `scope`, `activatedAt`                                         | The owner states it, answers a proposal, or names it again while it is dormant.                                                                                                                  | It is merged, goes dormant, is superseded, or is retired.                                                                                                                                                    | Delivered in full by weight and scope. Listed in `lervo knowledge rules show`.                                                                   |
| `dormant`    | `ruleId`, `dormantSince`, `lastApplicableAt`                                                          | An active `normal` or `reference` rule matched no turn's scope for 60 days. A `required` rule never goes dormant.                                                                                | A turn's scope matches it, or the owner names it, and it returns to `active` with its text unchanged.                                                                                                        | Not delivered. Named once in the after-the-fact notice when it goes dormant, and listed in `lervo knowledge rules show --dormant`.               |
| `superseded` | `ruleId`, `supersededBy`, `evidence` (`named_by_owner` or `conflict_check`, with the check's version) | A newer owner rule names it as replaced; the conflict check matches it with evidence and the owner confirms; or the owner confirms a merge that combines it into another rule (reason `merged`). | The owner restores it. It returns to `active`, and the successor keeps its own state.                                                                                                                        | Named in the after-the-fact notice and in the successor's record. Never delivered.                                                               |
| `retired`    | `ruleId`, `retiredBy` (`owner`), `reason`                                                             | The owner retires it in conversation or with `lervo knowledge instruction retire`.                                                                                                               | The owner restores it. It returns with its text unchanged.                                                                                                                                                   | Named in the after-the-fact notice. Kept in history and readable with `lervo knowledge rules show --retired`.                                    |

No transition deletes a rule's text. A superseded or retired rule stays in store history and can be restored without retyping it. A Lervo-derived write never supersedes or retires an owner rule. Only an owner statement can, or a conflict check with evidence that the owner confirms. Attention shows the pending confirmation, and the rule stays active until the owner answers, so no work waits.

## Measurement

Each active rule records three counts:

- how often it was delivered (`selected` and `loaded`);
- how often a session proved it was used, through an acknowledgement or an action rationale that names it;
- how often it was broken.

A rule is broken when a check it backs fails, a review finding cites it, or the owner corrects work by restating it. These counts stay separate, as invariant 3 requires, and none is inferred from another. A `normal` rule broken three times in 30 days is proposed for `required`. The proposal reaches the owner as attention, and the weight changes only on the owner's answer.

## Consolidation

Lervo proposes these three changes. The owner's answer applies them:

- Merging combines similar rules into one active rule. The merged rule lists every source rule, and each source becomes `superseded` with reason `merged` and evidence `conflict_check`. A statement merged into an existing rule at intake changes no state; it adds a source.
- Dormancy follows the state table above and needs no owner answer, because a dormant rule returns by itself when its scope matches.
- Retiring and superseding require the owner and always leave a record.

## Carrying rules across repositories

A repository that is created from, or moved from, another one imports the other repository's active rules as `proposed`, with `proposedBecause: imported`. The rules of axli's predecessor, lab-1, never reached axli. Feedback that sits in a provider's private memory, such as Claude's, is imported the same way. Lervo never writes rules into provider memory.

## The 2026-11-30 knowledge review

The same lifecycle implements six findings of the review of what agents know:

1. A decision or correction the owner gives an agent becomes expertise that agent recalls in later work. It is kept as a decision record, not as a rule.
2. An agent remembers the outcome of work it finished, such as a merged pull request or a verified fix, so later turns do not redo or contradict it.
3. Every turn, not only session start, receives the rules and memories its scope selects.
4. Delivery records injection only from adapter evidence, as `knowledge.delivery.observed` requires.
5. Feedback in provider private memory is imported as `proposed` rules.
6. Decisions made under the owner's delegation are kept apart from the owner's own rules.
