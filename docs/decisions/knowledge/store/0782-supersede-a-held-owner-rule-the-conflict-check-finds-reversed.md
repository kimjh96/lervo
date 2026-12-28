# ADR-0782: Supersede a held owner rule the conflict check finds reversed

Status: `accepted`
Decision date: 2026-12-08
Amends: [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (The later statement), [durable instruction intake](../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md), [instruction-capture runtime](../../../specifications/knowledge/instruction-capture/runtime.md), [ADR-0755](../maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md) (settling a kept assessment may also call the conflict check), [ADR-0304](../semantics/0304-bounded-instruction-registry-and-semantic-durable-rule-intake.md) (a reversal is no longer pending), [ADR-0376](../semantics/0376-install-reviewed-durable-instruction-intake.md) (intake ends a reversed rule)
Amended by: [ADR-0979](../documents/capture/0979-store-one-rule-for-what-one-owner-message-says-once.md) (the check also judges a rule from the same words that states the new one), [ADR-1063](../documents/capture/1063-replace-only-the-sentences-a-later-rule-takes-the-place-of.md) (a held rule with sentences left to follow stays in force and only the cited sentences are replaced; the answer is schema version 2)
Related: [ADR-0687](0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0707](../documents/capture/0707-store-an-owner-amendment-of-one-clause-backed-by-the-rule-it-amends.md), [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)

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
- The two follow-ups this decision first left open are settled by the amendment below: why a held rule stays is recorded in the statement's version, and a merged rule is listed as a source.

## Amendment: the statement's version records what it kept and merged

Decided on 2026-12-08 for pli_ddffbd3b and pli_c9346b3b. Two gaps stayed after the decision above:

- Capture computed why it kept each held rule and then dropped the reasons (`instruction-capture-settlement.ts` stored only `checked.supersedes`). Intake printed its reasons to the terminal and kept them nowhere. So under the store nothing recorded that two rules stayed in force side by side, or why, and the learned notice named no kept rule from the store.
- A held rule superseded as `merged` was not listed as a source of the newer rule, which the rule lifecycle's "Merging" section requires.

### Where the record lives

The newer rule's `rule_profile` item holds both records. The owner writer already publishes that item in the statement's own store version.

- **`heldKept`**: `[{ruleId, reason}]`, sorted by rule ID, at most 16. It holds each rule the statement held that its version left in force. `reason` is one of `unrelated`, `scope_not_shared`, `citation_unverified`, `check_failed`, `rule_absent`, `check_deferred`, `check_not_run`, or `rule_changed`. The writer computes the list, because only the writer knows which checked supersessions the hash guard refused (`rule_changed`). A held rule that nothing judged is `check_not_run`. A held rule another write superseded or retired before the version is written is out of force, so it is not listed. Since [ADR-1063](../documents/capture/1063-replace-only-the-sentences-a-later-rule-takes-the-place-of.md) it also holds the rules whose replaced sentences came back, after the held ones, and the bound drops from the end. Each statement replaces the list. A statement that holds nothing removes it, so an earlier statement's list never reads as current.
- **`mergedFrom`**: the rule IDs merged into this rule, oldest merge first, at most 64. Each version that supersedes a rule as `merged` appends it. The list stays when the owner restates the rule with new text, because a rule's sources do not depend on its wording. Past the bound the oldest entries drop out. Their `merged` state events stay in the store. The list is the merge history: restoring a source leaves it in the list, and the readers below show only the sources this rule still supersedes.

Privacy: rule IDs and closed reasons only, with no rule text and no owner words. Failure meaning: a profile without `heldKept` records nothing kept. That covers a writer from before this amendment, a statement that held nothing, and a restore, which states nothing. It never means a rule was kept without a reason. A profile with either field malformed does not parse, as any malformed profile does not.

The candidate carries the check's reasons to the apply as `checkedKept: [{ruleId, reason}]`. Validation refuses an empty list, a duplicate, the candidate's own rule, a rule also in `checkedSupersedes`, a reason outside the set, and extra keys. An empty list is left out, so candidate IDs do not change. Capture and intake both fill it, and both apply through the same writer, so the two paths record the same way.

### Where the owner sees it

- **Learned notice**: under the store, a stated rule whose version's profile lists `heldKept` reads `stored owner rule … (kept rule_x (reason), not named as replaced; retire one with lervo knowledge instruction retire <rule-id>)`. A restored rule shows no kept list, since no statement made one.
- **`lervo knowledge rules show <rule-id>`**: a `Related rules` section shows `Merged from: …`, each listed source that is still `superseded` with `supersededBy` this rule, and `Kept beside it when stated: rule_x (reason)`.
- **Intake**: `heldReplacementKept` now comes from the writer's list. The repository route records no list, so it shows the check's reasons, and `check_not_run` where no check ran. Before this amendment it showed `rule_changed` for any rule the check never judged. A statement the store already holds as current runs no check and writes no version. Intake reports each held rule with the reason the rule's profile recorded when that text was stated, and `check_not_run` for a held rule the profile does not list. A held rule whose text changed after that statement is `rule_changed`, because the recorded reason judged text the rule no longer has. The owner writer is the only writer of a rule's text and records the list anew with each text, so the comparison is between the two rules' last content versions. A profile-only change, such as a state change or a restore, moves neither version. Before pli_36d3643c, intake returned the held paths with no `heldReplacementKept`.

### Rejected alternatives

- **A new event, or an optional field on `knowledge.rule.state_changed`.** Either one needs event schema 26 and its writer activation. Until a repository activates it, nothing would be recorded at all. The `stated` state event is also emitted only when a rule's state changes, so a restatement would lose the record. The profile is already versioned, published in the statement's own version, and read by older binaries, because the profile parser accepts keys it does not know.
- **Recording the kept rules on the held rule's profile.** A kept rule is unchanged by the statement. Writing to its profile would publish a version of a rule nobody changed, and its next statement would overwrite the record.
- **A new ADR.** This settles two follow-ups the decision above listed, on the same day and with the same writer, so it amends that decision.

Failure meaning across versions: an older binary refuses a candidate that carries `checkedKept`, as it refuses `checkedSupersedes`. The CLI and the knowledge resident must therefore run the same release.

## Verification

- `packages/repository-knowledge/test/knowledge-rule-conflict-contract.test.ts`: the request carries no rule ID; the parser maps citations to IDs and digests the answer; answers out of contract throw.
- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: `checkedSupersedes` round-trips, leaves the candidate ID unchanged when empty, and refuses each malformed entry.
- `apps/cli/test/knowledge-rule-conflict-supersede.test.ts`: the replay of rule_105c over rule_7f11 supersedes rule_7f11 by Lervo in rule_105c's version with three evidence references; a rule rewritten after the check stays in force; a write without evidence supersedes nothing; each kept reason; a repeat as `merged`; an absent rule asks nothing.
- `apps/cli/test/knowledge-store-writers.test.ts`: intake supersedes the held rule on a contradiction, in the version of the owner's statement, and keeps it as `unrelated` otherwise. A statement already current reports the reason its stated version recorded, and `check_not_run` when that version recorded none. It reports `rule_changed` for a held rule rewritten after the statement, even after the stated rule is restored, and keeps the recorded reason when the held rule changed only its profile.
- `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts`: capture's candidate carries the supersession, no rule ID reaches the provider, and the call records usage at `owner_rule_conflict_check`.

For the amendment:

- `packages/repository-knowledge/test/knowledge-rule-held-kept.test.ts`: each held rule that was not superseded is kept, sorted and bounded, as `rule_changed` or `check_not_run` where that applies. Sources append in merge order and drop the oldest past 64. A malformed `heldKept` or `mergedFrom` makes the profile unreadable.
- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: `checkedKept` round-trips, leaves the candidate ID unchanged, and refuses each malformed entry, including a rule the check also superseded.
- `apps/cli/test/knowledge-rule-conflict-supersede.test.ts`: the writer records each kept rule with the check's reason. It records `rule_changed` and `check_not_run`, and a later statement that holds nothing removes the list. A repeat makes the held rule a source of the newer rule, kept through a restatement and shown by `rules show`; after the source is restored, or superseded by another rule, `rules show` no longer lists it. A rule replaced by name, or reversed as `newer_statement`, is not a source. A held rule another statement superseded first is not recorded as kept.
- `apps/cli/test/knowledge-store-writers.test.ts`: intake's version records `unrelated` and `rule_changed` on the statement's profile. A repeat lists the held rule as a source.
- `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts`: capture's candidate carries `checkedKept`. Its apply records the reason in the statement's profile and reports it.
- `apps/cli/test/learned-notice-store.test.ts`: the learned notice shows `kept rule_x (scope_not_shared)` from the store and shows no kept list for a restored rule.
