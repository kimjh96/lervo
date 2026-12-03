# Rule lifecycle

Status: `active`
As of: 2026-12-01

This page defines how an owner rule in [the knowledge store](../knowledge-store.md) enters, is used, and is consolidated, for [ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md#rule-lifecycle). [Events](events.md#rule-lifecycle) records each transition, and [delivery](delivery.md) decides when a rule reaches an agent. Until the store migration applies to a repository, [durable instruction intake](../../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md) applies there. A generated rule is deleted there only when a newer rule declares that it replaces it and names its rule ID. A listed rule the newer rule does not name stays, and the learned notice reports it as kept.

## Who decides

The owner decided on 2026-11-30 that rules run without waiting for the owner, following [ADR-0561](../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md). Lervo makes every lifecycle decision on this page: sorting, weight, merging, dormancy, superseding, and retiring. Each decision:

- rests on evidence: the sentences the conflict check matched, delivery and use counts, violation counts, or a newer owner statement;
- is a versioned store write, so it can be undone without retyping any text;
- is told to the owner after the fact in one line with its undo, such as "Merged 2 rules into 1 · undo: `lervo knowledge rules restore <rule-id>`."

Nothing waits for the owner. The owner changes any decision by saying so; that statement is evidence like any other.

### Evidence a decision needs

- **No list alone.** A classifier's list of rules a statement replaces never decides anything; issue #830 deleted three unrelated rules that way. Superseding, merging, and retiring for a reason other than a missing scope each need the conflict check.
- **The conflict check.** It runs independently for each pair of rules, with the two rules' full text, and returns whether they share a scope and whether they contradict, repeat, or are unrelated, with the sentences that show it. Its verdict and the digests of those sentences are the transition's evidence. It runs for every pair a decision would change, a rule kept in the owner's own words included.
- **The later statement.** A newer owner statement supersedes an older rule only when capture sorted it as a standing rule and the conflict check found the two share a scope and contradict. A passing remark, a task instruction, or a decision never supersedes a rule. Two owner writes to the same rule item are a store conflict instead, and the later one in the writer's receipt order is in effect ([writes and conflicts](../knowledge-store.md#writes-and-conflicts)).
- **Undo.** Every transition is a version. `lervo knowledge rules restore <rule-id>` returns a rule to its state and text before the transition, without retyping it. A restore is recorded as Lervo's (`by: lervo`) and needs `--evidence`, such as the digest of the owner turn that asked for it. It is recorded as the owner's only when a person at an interactive terminal, with both stdin and stdout attached, answers `yes` to its confirmation. No environment variable decides this, and no flag skips the question. Without a terminal and without evidence, it is refused and nothing changes. A terminal is not proof of a person: an agent can open a pseudo-terminal, for example with `script` or `expect`, and type `yes`. The confirmation stops a restore by mistake or by script, not a deliberate one.

### How the owner is told

Each transition produces one notice line with its undo. It reaches the owner through:

1. the [learned notice](../../../decisions/execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) at the start of the owner's next session;
2. the ADE's bottom notice, when the ADE is open.

`knowledge.notice.recorded` records whether each line was shown, and on which channel. A line not shown within 24 hours goes into the next session-start delivery of the conversation's lead, who tells the owner. Its notice record then names that channel. A line that reached no channel stays recorded as `unseen`, so a missing notice is a fact in the store, not a silence.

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

A rule starts as `normal`, or `required` when the owner's statement itself makes it mandatory, or `reference` when capture is unsure. Each weight change is told after the fact with its undo.

- Lervo raises a `normal` rule to `required` only on violation evidence: three `knowledge.rule.violation_observed` events in 30 days, each naming its check result, review finding, or owner turn.
- A `required` rule that Lervo raised returns to `normal` after 30 days without a violation (reason `violations_stopped`). A `required` rule holds an agent only at the acknowledgement gate, which is a backstop under AGENTS.md invariant 10, not an admission gate. A raise that holds work by mistake is therefore bounded and undone.
- Lowering a weight because a rule is not used waits for the use measurement (see [Measurement](#measurement)).

Scope names paths, roles, phases (`design`, `implementation`, `review`), and actions (`edit`, `commit`, `push`, `merge`, `claim`). Delivery selects by scope, so an action receives the rules for that action only. A rule with no narrower scope applies to every action and is delivered once per session.

## States

Each state is a field of the rule item in the store. A state change is a store write, so it gets a version, and a transition always leaves an event.

- **`active`.** Required fields: `ruleId`, `text`, `sources`, `weight`, `scope`, `activatedAt`. It enters when the owner states it, when a dormant rule is needed again, or when a superseded or retired rule is restored. It leaves when it goes dormant, is superseded, or is retired. It is delivered by weight and scope and listed in `lervo knowledge rules show`.
- **`dormant`.** Required fields: `ruleId`, `dormantSince`, `dormantBecause` (`scope_unmatched`, `imported`, or, once enabled, `unused`). It enters when it matched no action for 60 days, or was imported from another repository or from provider memory. It returns to `active`, with its text unchanged, when an action's scope matches it, the delivery offers its title line, and the agent reads or names it; or when the owner names it. It is not pushed into turns. The after-the-fact notice names it, and `lervo knowledge rules show --dormant` lists it.
- **`superseded`.** Required fields: `ruleId`, `supersededBy`, and `evidence` (`newer_statement`, `conflict_check`, or `merged`, with the digests of the matched sentences). It enters when a newer owner statement contradicts it, when the conflict check matches it with evidence, or when a merge combines it into another rule. It returns to `active` when restored; the successor keeps its own state. The after-the-fact notice names it with its undo. It is never delivered.
- **`retired`.** Required fields: `ruleId`, `retiredBecause` (`owner_said` or `scope_gone`), and `evidenceRefs`. It enters when the owner says to drop it, or when every path its scope names is gone from the repository. Only the owner retires a rule with `owner_said`; a change by Lervo with that reason is refused (`owner_words_required`), whatever its evidence. The caller states `by` itself, so a command that changes a rule's state passes `by: owner` only after it has confirmed the owner's words, as `lervo knowledge instruction retire` does: quotes found in messages the owner sent in the app and an agreeing independent check, or a person's yes at an interactive terminal. It never takes `owner` from its request. It returns, with its text unchanged, when restored. The after-the-fact notice names it with its undo, and `--retired` lists it.

A `required` rule never goes dormant by itself. No transition deletes a rule's text: a dormant, superseded, or retired rule stays in store history and comes back with `lervo knowledge rules restore <rule-id>`. A Lervo-derived write never changes an owner rule's text; it changes only state, weight, and scope.

### Where the lifecycle is stored

Each owner rule has one `rule_profile` item in the store, `profile_<the rule's digest>`, holding its state, weight, scope, and why it last changed, with the content hash of the rule text it was decided on. A change is a new version of that item, so it never touches the rule's text. `knowledge.rule.state_changed` or `knowledge.rule.weight_changed` names that version and the change's evidence and is recorded in the same transaction as the version, so neither exists without the other. Retrying a change that is complete writes nothing and returns its event. A profile version left without its event, by a write that stopped in between, gets that event exactly once when the same change is retried.

Until a rule has a profile, its state, weight, and scope are what its frontmatter says. Delivery reads the profile over the frontmatter while the rule's text is the one the profile was decided on.

When the owner rewrites a rule, the rewrite is the owner stating it again, and the owner can change any decision by saying so. The owner writer publishes the new text, the profile it gives the rule, and the events of what it changed in one version:

- The new text's state, scope, and weight apply. A dormant, superseded, or retired rule the owner rewrites is active and delivered again, unless the text names another state.
- A weight Lervo raised on violations stays only while the new text names no weight of its own.
- A changed state records `knowledge.rule.state_changed`, and a changed weight `knowledge.rule.weight_changed`, each with `by: owner` and `reason: stated`. A rule the store did not hold records `fromState: null`.
- A rule the statement declares and names as replaced becomes `superseded` in the same version, with `reason: newer_statement`. Its text stays in the store.

Text a profile was not decided on therefore changed without the owner: a migration import, formatting, or a Lervo write. That change moves only the profile's `basedOn` and the scope the text names. The state and the weight stay, a weight Lervo raised included, so a dormant rule stays dormant.

Each evidence reference counts once. A raise to `required` names three distinct `knowledge.rule.violation_observed` events of that rule from the last 30 days, and the store checks each before the change.

`lervo knowledge rules restore <rule-id>` returns a rule to `active`, with its text unchanged. From the owner's own terminal it is recorded as `by: owner`. From an agent session (a Lervo agent or conversation, or a provider session), it is recorded as `by: lervo` and needs `--evidence <evt_…|sha256:…>`, such as the digest of the owner turn that asked for it, so an agent's action is never recorded as the owner's.

While a repository holds its own rules, their lifecycle is not stored, and a change is refused with that reason. A restore to the repository writes each rule's current state, weight, and dormancy reason into its frontmatter, so it is delivered as the store delivered it ([migration](migration.md), "Rollback").

The `rule_profile` item kind is part of event schema 20 ([events](events.md)), the only schema the store writes at. Schema 19, as 0.76.0 shipped it, refuses it, and a 0.76.0 reader blocks the writer from activating 20. A profile version leaves the rule-set digest, the hash of the owner rules' text, unchanged.

The acknowledgement gate compares a delivery-set digest instead: the digest of the owner rules and their profiles. A rule going dormant, being retired, or changing weight then asks a session to acknowledge again. The rule-set digest keeps its meaning, the hash of the owner rules' text, because released readers read it. Product owner decision, 2026-12-01, on Orin's review.

## Measurement

Each rule records, per session and in total:

- how often it was delivered (`selected` and `loaded`);
- how often a session proved it was used, through an acknowledgement or an action rationale that names it;
- how often it was broken: a check it backs failed, a review finding cites it, or the owner corrected work by restating it.

These counts stay separate, as invariant 3 requires, and none is inferred from another. The used share is `used` over `loaded`, reported per rule, per repository, and per adapter; `used` counts only named evidence. A low share means delivery selects badly, and the next change fixes selection rather than adding rules.

Agents follow many rules without naming them, such as "answer in Korean", so a kept rule can count zero uses. Dormancy and lowered weight for an unused rule therefore stay off until Lervo measures how often a followed rule is also cited, per adapter, and the citation rate makes zero uses meaningful. Until then a rule goes dormant only when its scope stops matching.

## Consolidation

Lervo applies these on evidence and tells the owner after the fact:

- **Merging** combines rules the conflict check finds saying the same thing. The merged rule lists every source rule, and each source becomes `superseded` with reason `merged`. A statement merged into an existing rule at intake changes no state; it adds a source.
- **Dormancy** follows the states above.
- **Superseding and retiring** follow the states above, each with its evidence.

## Carrying rules across repositories

A repository that is created from, or moved from, another one imports the other repository's active rules as `dormant` with `dormantBecause: imported`. Each one returns when an action's scope matches it and the agent uses it, so only the rules the new repository needs come back. The rules of axli's predecessor, lab-1, never reached axli. Feedback that sits in a provider's private memory, such as Claude's, is imported the same way. Lervo never writes rules into provider memory.

## Agent memory

An agent's memory follows the same principle: it keeps what later work needs and nothing that only fills context. [Agent memory](agent-memory.md) sets its directions, and [ADR-0693](../../../decisions/knowledge/store/0693-keep-agent-memory-as-merged-entries-in-the-knowledge-store.md) (proposed) sets how entries are written, delivered, measured, and raised to the team.

- It keeps results, decisions, feedback, and commitments, each once, keyed by subject. A repeat merges into the existing entry.
- The per-turn conversation notes of ADR-0648 are removed. The knowledge resident captures an entry from the agent's turn only when the turn produced one.
- It is delivered like a rule: before an action its scope matches, once per session, within the same budget.
- Its dormancy, superseding, restore, and retirement follow this page's decisions. Dormancy for an unused entry waits for the same citation measurement as for rules.

## The 2026-11-30 knowledge review

The lifecycle implements six findings of the review of what agents know:

1. A decision or correction the owner gives an agent becomes expertise that agent recalls in later work, as a decision record.
2. An agent remembers the outcome of work it finished, so later turns do not redo or contradict it.
3. An action, not only session start, receives the rules and memories its scope selects.
4. Delivery records injection only from adapter evidence, as `knowledge.delivery.observed` requires.
5. Feedback in provider private memory is imported as dormant rules.
6. Decisions made under the owner's delegation are kept apart from the owner's own rules.
