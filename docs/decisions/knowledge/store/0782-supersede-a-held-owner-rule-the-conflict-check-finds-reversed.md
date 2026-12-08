# ADR-0782: Supersede a held owner rule the conflict check finds reversed

Status: `accepted`
Decision date: 2026-12-08
Amends: [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (The later statement), [durable instruction intake](../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md), [instruction-capture runtime](../../../specifications/knowledge/instruction-capture/runtime.md)
Related: [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0707](../documents/capture/0707-store-an-owner-amendment-of-one-clause-backed-by-the-rule-it-amends.md), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0755](../maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md)

## Context

On 2026-12-08 the owner withdrew a rule: `rule_105c911d61d7484d65817b09` ("Leave existing projects under ~/orca in place and start fresh in Lervo") says it replaces the earlier rule that moved every ~/orca project. Capture classified it as a replacement of `rule_7f11dd72b08f5960b6cf9233`, but both stayed in force and were both delivered, until the older rule was retired by hand at store version 1841.

Cause: `planDurableInstructionReplacements` deletes or supersedes a listed rule only when the new text names its rule ID or keeps its title word for word (ADR-0707). Owner words never carry a rule ID, so the listed rule is held as `replacement_not_named` and stays. The rule lifecycle names the conflict check as the evidence that lets a later statement supersede a rule, and `decideFromConflictCheck` implements its decision, but nothing called it: no provider call produced a verdict, and no write applied one.

## Decision

### Each held rule is judged against the statement

- **One call per held rule.** Before the statement's candidate is stored, each rule in `heldReplacementPaths` is read from the store and judged against the statement in one no-capability provider call (`owner_rule_conflict_check`). A statement holds at most 16 rules, the classifier's `replaces` bound.
- **No IDs reach the model.** The request carries the two rules as `olderRule` and `newerRule`, each the Markdown text without frontmatter. The parser maps `older` and `newer` back to the rule IDs, so the model has no ID to copy or invent.
- **The answer.** `{schemaVersion: 1, sharedScope, relation: contradict | repeat | unrelated, citations: [{rule: older | newer, sentence}]}`, at most 8 citations of at most 600 characters. An answer out of contract decides nothing. The check's reference is the sha256 digest of the canonical answer.
- **Verified citations.** Each cited sentence must be in the text of the rule it names, compared after whitespace is normalized, and both rules must be cited. Otherwise the rule is kept as `citation_unverified`.
- **The decision.** A shared scope with a verified contradiction supersedes the held rule as `newer_statement`; a verified repeat supersedes it as `merged`. The evidence is the check's reference and the digest of each cited sentence.
- **Kept with a reason.** Every other outcome keeps the held rule in force: `unrelated`, `scope_not_shared`, `citation_unverified`, `check_failed`, or `rule_absent` (the store no longer has it, and nothing is asked). Intake adds `check_deferred` and `check_not_run` when no check could run, and `rule_changed` when the store refused the supersession.

### The store applies it in the statement's version

- The candidate carries `checkedSupersedes`: each superseded rule's ID, the sha256 of the text the check read (`olderContentHash`), the reason, and the evidence references. Validation refuses an empty list, a duplicate, the candidate's own rule, another reason, an empty or malformed reference, and extra keys. An empty list is left out, so candidate IDs do not change.
- `writeOwnerKnowledgeRule` supersedes each entry in the same store version that stores the statement, with `by: lervo`, `supersededBy` the statement's rule, and the evidence. It does so only while the ledger's content hash of the held rule still equals `olderContentHash`; a rule rewritten after the check stays in force.
- `decideKnowledgeRuleChange` refuses a change by Lervo without evidence (`evidence_required`), so a writer that drops the references supersedes nothing.
- Only the store route carries the decision. The repository route, before the store migration, keeps every held rule, as before.

### Where it runs

- **Intake** (`lervo knowledge instruction intake`) asks through the same provider ask as scope derivation. It returns the rules still kept in `heldReplacementPaths` with their reasons in `heldReplacementKept`, and prints `kept, not named as replaced: <path> (conflict check: <rule-id> <reason>)`.
- **Capture** runs the checks after the statement's cross-check agrees. Each call is admitted as a cross-check is (ADR-0755), outside the foreground share, and records usage with `stage: owner_rule_conflict_check`. A deferred check defers the cycle as a deferred cross-check does; a failed check keeps that rule and stores the candidate.

### New fields

- **`checkedSupersedes`** on the durable-instruction candidate. Privacy: rule IDs, a content hash, a closed reason, and digests; no rule text. Failure meaning: an older binary refuses a candidate that carries it (exact-key validation), so the CLI and the knowledge resident must run the same release.
- **`heldReplacementKept`** in the intake result. Privacy: rule IDs and closed reasons. Failure meaning: absent from an older CLI, whose held rules were never checked.

No event type changes: the supersession is the existing `knowledge.rule.state_changed` event with `by: lervo` and its `evidenceRefs`.

## Rejected alternatives

- **Trusting the classifier's list.** Issue #830 deleted three unrelated rules that way; a list alone still decides nothing.
- **Asking the owner to confirm.** ADR-0561 decides without waiting for the owner; every supersession is a version that `lervo knowledge rules restore <rule-id>` undoes.
- **Sending rule IDs to the model.** A model given the IDs can return one it was not asked about. The older and newer labels leave it nothing to name.
- **Superseding in a later version.** A delivery between the two versions would carry both rules. One version makes the statement and its effect land together.

## Consequences

- A newer owner statement that reverses an older rule without naming it now takes it out of force, with evidence and an undo, instead of leaving both delivered.
- A statement with held rules costs one provider call per held rule at intake and in capture.
- Follow-ups: a held rule superseded as `merged` is not yet listed as a source of the newer rule, as merging in the rule lifecycle describes; capture records no reason for a held rule it kept.

## Verification

- `packages/repository-knowledge/test/knowledge-rule-conflict-contract.test.ts`: the request carries no rule ID; the parser maps citations to IDs and digests the answer; answers out of contract throw.
- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: `checkedSupersedes` round-trips, leaves the candidate ID unchanged when empty, and refuses each malformed entry.
- `apps/cli/test/knowledge-rule-conflict-supersede.test.ts`: the replay of rule_105c over rule_7f11 supersedes rule_7f11 by Lervo in rule_105c's version with three evidence references; a rule rewritten after the check stays in force; a write without evidence supersedes nothing; each kept reason; a repeat as `merged`; an absent rule asks nothing.
- `apps/cli/test/knowledge-store-writers.test.ts`: intake supersedes the held rule on a contradiction, in the version of the owner's statement, and keeps it as `unrelated` otherwise.
- `apps/cli/test/instruction-capture-held-check.test.ts`: capture's candidate carries the supersession, no rule ID reaches the provider, and the call records usage at `owner_rule_conflict_check`.
