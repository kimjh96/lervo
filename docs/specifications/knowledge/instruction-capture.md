# Owner-turn instruction capture

Status: `wired`
As of: 2026-11-02

This contract implements [ADR-0467](../../decisions/knowledge/documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) and the instruction-capture and conversation-decision part of [ADR-0457](../../decisions/knowledge/documents/0457-degrade-knowledge-intake-per-file-and-consolidate-documents.md), as amended by [ADR-0545](../../decisions/knowledge/documents/capture/0545-apply-owner-stated-rules-without-a-review-command.md) and [ADR-0561](../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md). It defines owner-turn intake, resident assessment, cross-check, storage, application, and delivery to every provider.

## Pipeline

What the owner sends in the app enters a transient queue without a provider call; a text given to a session in a terminal is only counted ([runtime](instruction-capture/runtime.md#entry-points)). Resident assessment produces a rule, a held decision, or nothing for none, personal preference, and covered outcomes. Under [ADR-0561](../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), a rule is stored only after an independent cross-check agrees with it. A first disagreement regenerates the turn once, with the cross-check's reasons as `priorCrossCheckDisagreement`; a second disagreement holds the rule as Lervo debt. An owner decision enters canon through the same cross-checked rule path, and only a decision that cannot be grounded as a rule is held. After capture, the resident applies every stored candidate: as a version of the [knowledge store](knowledge-store.md#stores-and-writers), or to `docs/instructions/generated/` while the repository still holds the rules. Nothing in this pipeline waits for the owner.

The same assessment also returns `planItems`: the work the exchange leaves open, written to the plan ledger and never part of rule capture. See [the plan ledger](plan-ledger.md#capture-s2).

## Cross-check before storage

The assessment call writes a normalized rule. A second governed no-capability call checks it in a fresh session (`durable_instruction_cross_check`, usage stage `instruction_cross_check`). The check sees the owner turn, the preceding agent turn, and the proposed rule, never repository files. For a rule the owner stated (`authority: explicit_user`), it checks fidelity. For an inferred rule, it also checks that the turn establishes the rule for future work.

- `agree`: the candidate is stored and applied in the next owner cycle. What the check compared is kept beside the rule on this Mac ([ADR-0959](../../decisions/knowledge/documents/capture/0959-keep-what-a-rule-check-compared-beside-the-rule.md)).
- `disagree`: nothing is stored. A held `cross_check_disagreement` entry records the rejection as Lervo debt.
- The call cannot run (`deferred`): the turn stays queued for a later cycle.
- The call fails or answers invalidly: the attempt counts like a failed assessment.

## Automatic application

Each owner resident cycle applies every stored candidate, whatever its authority, risk, operation, conflict, or confidence. Apply rebuilds the plan against current bytes; there is no catalog binding. While the repository holds the rules, a rule that replaces an older generated rule in the same scope deletes it in the same transaction and commit, and application writes the generated rule and records `knowledge.materialization.applied` with `operation: durable_instruction_intake`, binding an apply digest for the settling identity `lervo`. Under the store, a rule that replaces another supersedes it in the same store version. Automatic-apply failure does not fail the resident cycle.

The exchange of candidates between hosts was removed with the Hub ([ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md)). `lervo knowledge instruction review` is removed. `lervo knowledge instruction retire <rule-id>` is the undo, and the ADR-0549 learned notice reports each stored rule after the fact.

## Held items are Lervo debt

`decision` entries (owner decisions whose text does not fit a rule), `cross_check_disagreement` entries, and `owner_words_unmatched` entries (captured rules whose text does not fit a rule, with reason `rule_text_invalid`, and [rules an agent submitted](../execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#held-rules) that the owner's words did not confirm, shown with `heldKind: cross_check_disagreement`) project as `captured_decision` attention with state `lervo_debt`, `heldKind`, and `requiresUserAction: false`. `rule_needs_clarification` is no longer written; older state that holds it projects as `cross_check_disagreement`. `lervo knowledge instruction capture --dismiss <capture-id>` clears an item.

## Contract

- [Intake, assessment, storage, and events](instruction-capture/runtime.md)
- [Host parity and candidate exchange](instruction-capture/host-convergence.md)
- [Visibility and evaluation](instruction-capture/review-and-evaluation.md)
