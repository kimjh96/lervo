# Rule lifecycle

Status: `active`
As of: 2026-11-30

This page defines how an owner rule in [the knowledge store](../knowledge-store.md) enters, is used, and is consolidated, for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md#rule-lifecycle). [Events](events.md#rule-lifecycle) records each transition, and [delivery](delivery.md) decides when a rule reaches an agent. Until the store migration applies to a repository, [durable instruction intake](../../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md) applies there. A generated rule is deleted there only when a newer rule declares that it replaces it and names its rule ID. A listed rule the newer rule does not name stays, and the learned notice reports it as kept.

## Who decides

The owner decided on 2026-11-30 that rules run without waiting for the owner, following [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md). Lervo makes every lifecycle decision on this page: sorting, weight, merging, dormancy, superseding, and retiring. Each decision:

- rests on evidence: the sentences the conflict check matched, delivery and use counts, violation counts, or a newer owner statement;
- is a versioned store write, so it can be undone without retyping any text;
- is told to the owner after the fact in one line with its undo, such as "Merged 2 rules into 1 · undo: `lervo knowledge rules restore <rule-id>`."

Nothing waits for the owner. When two owner statements conflict, the later one is in effect, and the owner is told which text it replaced ([writes and conflicts](../knowledge-store.md#writes-and-conflicts)). The owner changes any decision by saying so; that statement is evidence like any other.

## Sorting at intake

Capture sorts each owner statement into one of three kinds before anything is stored:

- A standing rule governs later work, such as "the header never covers a part." It enters the lifecycle below.
- A task instruction governs only the current work. It becomes a completion criterion of that work's plan item, never a rule.
- A decision settles a choice, such as "we take option A." It is kept as a decision record and is never delivered as a rule. Decisions a product owner makes under the owner's delegation are recorded as decisions with the delegating rule named, apart from the owner's own rules. axli holds 21 such decisions.

A statement that says the same thing as an active rule is merged into that rule: the rule keeps its meaning, and the statement is added to its sources. When capture is unsure whether a statement is a standing rule, it stores the rule with weight `reference`, so it is found when asked for and never pushed into a turn. Its use decides whether it rises.

## Weight and scope

Every active rule has a weight and a scope.

- `required`: breaking it makes the result wrong. A check or a completion criterion enforces it, through the acknowledgement gate of [delivery](delivery.md#enforcement-points).
- `normal`: delivered just before an action its scope matches.
- `reference`: delivered only when an agent asks, through `lervo knowledge rules show` or a query.

A rule starts as `normal`, or `required` when the owner's statement itself makes it mandatory, or `reference` when capture is unsure. Lervo raises a `normal` rule to `required` when it is broken three times in 30 days, and lowers a rule whose delivery is not used (see [Measurement](#measurement)). Each change is told after the fact with its undo.

Scope names paths, roles, phases (`design`, `implementation`, `review`), and actions (`edit`, `commit`, `push`, `merge`, `claim`). Delivery selects by scope, so an action receives the rules for that action only. A rule with no narrower scope applies to every action and is delivered once per session.

## States

Each state is a field of the rule item in the store. A state change is a store write, so it gets a version, and a transition always leaves an event.

- **`active`.** Required fields: `ruleId`, `text`, `sources`, `weight`, `scope`, `activatedAt`. It enters when the owner states it, when a dormant rule is needed again, or when a superseded or retired rule is restored. It leaves when it goes dormant, is superseded, or is retired. It is delivered by weight and scope and listed in `lervo knowledge rules show`.
- **`dormant`.** Required fields: `ruleId`, `dormantSince`, `dormantBecause` (`unused`, `scope_unmatched`, or `imported`). It enters when it was delivered but not used for 30 days, matched no action for 60 days, or was imported from another repository or from provider memory. It returns to `active`, with its text unchanged, when an action's scope matches it and the agent uses it, or when the owner names it. It is not pushed into turns. The after-the-fact notice names it, and `lervo knowledge rules show --dormant` lists it.
- **`superseded`.** Required fields: `ruleId`, `supersededBy`, and `evidence` (`newer_statement`, `conflict_check`, or `merged`, with the digests of the matched sentences). It enters when a newer owner statement contradicts it, when the conflict check matches it with evidence, or when a merge combines it into another rule. It returns to `active` when restored; the successor keeps its own state. The after-the-fact notice names it with its undo. It is never delivered.
- **`retired`.** Required fields: `ruleId`, `retiredBecause` (`owner_said` or `scope_gone`), and `evidenceRefs`. It enters when the owner says to drop it, or when every path its scope names is gone from the repository. It returns, with its text unchanged, when restored. The after-the-fact notice names it with its undo, and `--retired` lists it.

A `required` rule never goes dormant by itself. No transition deletes a rule's text: a dormant, superseded, or retired rule stays in store history and comes back with `lervo knowledge rules restore <rule-id>`. A Lervo-derived write never changes an owner rule's text; it changes only state, weight, and scope.

## Measurement

Each rule records, per session and in total:

- how often it was delivered (`selected` and `loaded`);
- how often a session proved it was used, through an acknowledgement or an action rationale that names it;
- how often it was broken: a check it backs failed, a review finding cites it, or the owner corrected work by restating it.

These counts stay separate, as invariant 3 requires, and none is inferred from another. The used share of delivered rules is reported per repository and per adapter. A low share means delivery selects badly, and the next change fixes selection rather than adding rules. A rule delivered and never used for 30 days goes dormant.

## Consolidation

Lervo applies these on evidence and tells the owner after the fact:

- **Merging** combines rules the conflict check finds saying the same thing. The merged rule lists every source rule, and each source becomes `superseded` with reason `merged`. A statement merged into an existing rule at intake changes no state; it adds a source.
- **Dormancy** follows the states above.
- **Superseding and retiring** follow the states above, each with its evidence.

## Carrying rules across repositories

A repository that is created from, or moved from, another one imports the other repository's active rules as `dormant` with `dormantBecause: imported`. Each one returns when an action's scope matches it and the agent uses it, so only the rules the new repository needs come back. The rules of axli's predecessor, lab-1, never reached axli. Feedback that sits in a provider's private memory, such as Claude's, is imported the same way. Lervo never writes rules into provider memory.

## Agent memory

An agent's memory follows the same principle: it keeps what later work needs and nothing that only fills context.

- It keeps results (a merged pull request, a verified fix), decisions, and owner feedback, each once. A repeat merges into the existing entry. It does not keep a note of every reply, so the per-turn conversation notes of ADR-0648 shrink to these three kinds.
- It is delivered like a rule: before an action its scope matches, once per session, within the same budget.
- It is measured like a rule, and an entry not used for 30 days goes dormant.

## The 2026-11-30 knowledge review

The lifecycle implements six findings of the review of what agents know:

1. A decision or correction the owner gives an agent becomes expertise that agent recalls in later work, as a decision record.
2. An agent remembers the outcome of work it finished, so later turns do not redo or contradict it.
3. An action, not only session start, receives the rules and memories its scope selects.
4. Delivery records injection only from adapter evidence, as `knowledge.delivery.observed` requires.
5. Feedback in provider private memory is imported as dormant rules.
6. Decisions made under the owner's delegation are kept apart from the owner's own rules.
