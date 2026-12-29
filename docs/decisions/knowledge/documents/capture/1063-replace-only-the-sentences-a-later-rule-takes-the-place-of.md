# ADR-1063: Replace only the sentences a later rule takes the place of

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0782](../../store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md) (a verified contradiction or repeat supersedes the held rule only when nothing of it is left to follow, and the check's answer is schema version 2)
Amended by: [ADR-1068](1068-review-the-rules-in-force-and-end-what-is-over.md) (what a finished later rule replaced stays replaced)
Related: [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0707](0707-store-an-owner-amendment-of-one-clause-backed-by-the-rule-it-amends.md), [ADR-0979](0979-store-one-rule-for-what-one-owner-message-says-once.md), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) (The later statement)

## Context

An owner rule often holds several points. ADR-0782 let the conflict check answer only for the whole rule: contradict, repeat, or unrelated. A new statement about one point therefore had two outcomes, and both were wrong. It ended every other point of the older rule, or it left the reversed point in force beside itself.

On 2026-12-28T02:56:45Z in axli, `rule_5286fdde`, an exception to one point, superseded the safety rule `rule_1c43daf5` whole. The rule was out of force for 86 seconds, until it was restored by hand. `rule_d2bb2178` had ended and been restored the same way before.

Cause: the store had no way to record that a part of a rule is replaced, so a verified contradiction could only end the rule.

## Decision

### The check also says what is left

The conflict check's answer is `{schemaVersion: 2, sharedScope, relation, citations, olderRemains}`. `olderRemains` lists the older rule's sentences that a person who follows the newer rule fully, and never reads the older one, could still break: at most 8, of at most 600 characters each. A sentence the newer rule asks for in other words is not listed, and neither is a heading, a reason, or a point the newer rule says it replaces. When the model is unsure, it lists the sentence.

- With nothing left, the held rule is superseded whole, as ADR-0782 decides.
- With a sentence left, the held rule stays in force. Only the sentences the check cited from it are recorded as replaced.
- A sentence said to remain that is not in the older text makes the verdict `citation_unverified`, and the rule stays whole.
- An answer that breaks the contract decides nothing. That includes one that cites more than 8 sentences from one rule, because a replaced sentence left out would stay in force without a word.

### Where the replaced sentences live

The older rule's `rule_profile` item gains `replacedParts: [{by, sentences, checkRef}]`, in rule ID order of the later rules. A later rule has more than one entry when it took over what several rules had replaced: each entry keeps the check that judged it and holds at most 8 sentences, and a sentence is kept once, so the list is never longer than the rule's text. The older rule's text never changes. The candidate carries the parts to the apply as `checkedReplacedParts: [{ruleId, olderContentHash, sentences, checkRef}]`, at most 16, and no rule is in it and also in `checkedSupersedes` or `checkedKept`. The owner writer publishes the profile in the statement's own version, under the same guard as a supersession: the older rule must be in force with the text the check read. A refused part is recorded as `rule_changed` in the statement's `heldKept`.

The later rule's own profile lists the rules it replaced in part as `partlyReplaces`. A reader of the later rule finds them there and reads no others. The list is a way to the older rules, not the record: what is replaced now is in their `replacedParts`. A statement that ends a rule follows only that rule's list, so its cost grows with the rules it ends and not with all the rules the store holds. No link is therefore dropped: the list has no bound but the rules there are, and a rule the later one has since ended whole stays in it, because its marks count again when it is restored. When a linked profile cannot be read, the statement is not stored and the write fails, because a sentence could come back without a word.

- **A part lasts as long as the later rule.** When the later rule is superseded, retired by the owner, or gone, its part no longer applies and the older rule is whole again. One that is retired as `ended` keeps its part, because the owner got the change it asked for ([ADR-1068](1068-review-the-rules-in-force-and-end-what-is-over.md)). When the later rule's profile cannot be read, the part still applies, because its end is not known. A dormant later rule keeps its parts.
- **A later rule that is restated or merged** passes its parts to the statement that takes its place. Otherwise the sentences would come back beside a rule that says the same thing. When a statement merges several rules, it takes over the parts of all of them.
- **New text for the older rule** ends the parts whose sentences are no longer in it.
- **Undo.** `lervo knowledge rules restore <rule-id>` on an active rule with replaced parts drops them. It is recorded as `knowledge.rule.state_changed` from `active` to `active` with `reason: restored`. An active rule with none is `unchanged`.

### When the later rule is itself reversed

A value can change more than once. The oldest rule says 40 seconds, a later one replaces that sentence with 60, and a third says 90 and ends the second. The second rule's part ends with it, so the 40 would hold again beside the 90, although no one said so.

- **The third statement is checked against the oldest rule too.** The rules that a rule it ends, or replaces in part, had itself replaced in part join the held rules in the same check. This follows the chain as far as it goes. A rule the owner named as replaced ends without a check, but the rules it had replaced in part are judged. A rule that is restated or merged passes its parts on, so nothing is asked for it.
- **One statement makes at most 16 calls,** the held rules first. A rule past that is not judged.
- **What is not covered is written down.** After the checks, a sentence can still hold again: the check found the pair unrelated, failed, or did not run. The newer rule's profile then records it as `returnedParts: [{ruleId, by, sentences}]`, and `heldKept` gives the older rule with the reason. `heldKept` keeps its bound of 16: the rules the statement held come first, so a rule left out of it past the bound is one that `returnedParts` names. The intake result, the receipt of the store command, the learned notice, and `lervo knowledge rules show` name it. The sentence does hold again; whether it should is for the reader of that line.
- **Only the version that ended the rule records it.** Stating the same text again repeats the record, from the profile that holds it. A new text of the statement does not, because the sentences came back with the earlier one.

### When the owner states the older rule again

Words the owner says now ask for the whole rule, so its replaced sentences, and those that had ended (ADR-1068), hold again. The words are planned as a new statement of the same rule.

- **The later rule is judged with it.** A rule still in force that replaced a sentence joins the held rules: one the check finds contradicted is replaced in turn, and any other stays. One that is `ended` is not asked about.
- **Only newer words count.** They must be said after everything that took the sentences out of force, as ADR-0938 orders rules (`packages/repository-knowledge-runtime/src/rule-sentences-over.ts`, [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md)). Words the rule's source already holds bring nothing back, and neither does a correction ([ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md)), which reads earlier words again.
- **A rule that ended as a whole** comes back the same way: only by words said after it ended. A rule replaced and then retired needs words newer than both. Older words leave it, with `restates_inactive_rule`. A dormant rule has not ended, so words of any time bring it back, older ones without its replaced or ended sentences.
- **Words that capture calls covered** do the same once the independent check agrees. When the rule's text no longer gives its own ID, a new statement would be a second rule: the words are kept with the rule, its sentences stay over, and the settled turn says `covered_rule_parts_over` in `coveredUnknown`. The restore command brings them back.

### What a session receives

Every place that delivers a rule in full adds one note under its text: the later rule's ID, the replaced sentences, and that everything else still applies. The rule's content hash does not change when a part is replaced, so a session's delivered set records the hash with a digest of the parts. A session that holds the older rule is told once when a part is replaced, and once more when it is taken back.

### New fields

- **`replacedParts`** on the profile, and **`checkedReplacedParts`** on the candidate. Privacy: rule IDs, digests, and sentences quoted from a rule the store already holds in full. No owner words that are not in the rule. Failure meaning: a profile without the field has nothing replaced, and a malformed one does not parse. An older binary refuses a candidate that carries the new field, so the CLI and the knowledge resident must run the same release, as ADR-0782 already requires. An older binary reads a profile with the field and delivers the rule whole.
- **`partlyReplaces`** on the later rule's profile. Privacy: rule IDs. Failure meaning: a rule in it that cannot be read is named as unread (`rule_relation_unread`) where the later rule is shown, never as a rule left whole. A statement that ends the later rule is refused until that rule can be read.
- **`returnedParts`** on the profile of the rule that ended another, and in the results of the store write, the intake, and the store command. Privacy: rule IDs and sentences quoted from a rule the store already holds in full. Failure meaning: absent means that no sentence came back, or that an older binary wrote the version. A malformed one does not parse.
- **`returned`** in the learned notice. Privacy: rule IDs. Failure meaning: absent from an older CLI.
- **`profileUnread`** on a learned notice entry and on a shown rule. Privacy: a flag. Failure meaning: the rule's profile could not be read, so the notice says that what the rule kept or replaced in part is unknown, and `lervo knowledge rules show` says the same of its scope, its state, and its relations (`rule_profile_unread`).
- **`partlyReplacedPaths`** in the intake result and **`partlyReplaced`** in the learned notice. Privacy: rule paths. Failure meaning: absent from an older CLI.

### Where the code is

- **The check's question and answer:** `packages/repository-knowledge/src/knowledge-rule-conflict-contract.ts`, `packages/repository-knowledge/src/knowledge-rule-conflict.ts`, and `packages/repository-knowledge-runtime/src/knowledge-rule-conflict-check.ts`, which asks and decides.
- **What the statement carries to the apply:** `packages/repository-knowledge/src/durable-instruction-checked-rules.ts`, with the shared key check in `packages/repository-knowledge/src/exact-object-keys.ts`. It is written by `apps/cli/src/durable-instruction-held-check.ts` and `packages/repository-knowledge-runtime/src/instruction-capture-stored-candidate.ts`, and applied by `packages/repository-knowledge-runtime/src/durable-instruction-store-apply.ts`, `packages/repository-knowledge-runtime/src/durable-instruction-resolution.ts`.
- **The parts in the profile:** `packages/repository-knowledge/src/knowledge-rule-replaced-parts.ts`, `packages/repository-knowledge/src/knowledge-rule-profile.ts`, `packages/repository-knowledge/src/knowledge-rule-profile-item.ts`, `packages/repository-knowledge/src/knowledge-rule-lifecycle.ts`, `packages/repository-knowledge/src/knowledge-rule-held-kept.ts`. They are written by `packages/repository-knowledge-runtime/src/knowledge-owner-writes.ts`, `packages/repository-knowledge-runtime/src/knowledge-owner-replacements.ts`, `packages/repository-knowledge-runtime/src/knowledge-owner-replaced-parts.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-changes.ts`.
- **What a reader or a session gets:** `packages/repository-knowledge-runtime/src/knowledge-store-reads.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-relations-now.ts`, `packages/repository-knowledge/src/knowledge-change-delivery.ts`, `packages/repository-knowledge/src/knowledge-delivery-selection.ts`, `apps/cli/src/terminal-launch-carried-rules.ts`, `apps/cli/src/learned-notice-format.ts`, `apps/cli/src/knowledge-rule-parts-format.ts`.
- **How a write says what it replaced, kept, or let come back:** `apps/cli/src/durable-instruction-intake.ts` and `apps/cli/src/durable-instruction-intake-outcomes.ts` give the intake result, `apps/cli/src/durable-instruction-intake-format.ts` words it for `apps/cli/src/knowledge-durable-instruction-command.ts`, `apps/cli/src/knowledge-store-format.ts` prints the receipt of the store command, and `apps/cli/src/learned-notice-state.ts` and `apps/cli/src/learned-notice-store.ts` keep the learned notice.
- **Which rules a statement is judged with:** `packages/repository-knowledge-runtime/src/instruction-store-planning.ts` finds the rules another had replaced in part, `packages/repository-knowledge-runtime/src/knowledge-rule-conflict-check.ts` follows them, and `packages/repository-knowledge-runtime/src/instruction-capture-held-check.ts`, `apps/cli/src/durable-instruction-held-check.ts`, and `apps/cli/src/durable-instruction-same-words.ts` say which rule is only restated.
- **A rule stated again:** `apps/cli/src/durable-instruction-intake-current.ts` and `packages/repository-knowledge-runtime/src/instruction-capture-covered-rule.ts`.

## Rejected alternatives

- **Rewriting the older rule without the replaced sentences.** Lervo never changes an owner rule's text. A rewrite would also lose the sentence when the later rule ends.
- **Splitting every rule into one item per point.** It would change the identity of every rule in force and of the evidence that names it. Only a rule a later statement touches needs the distinction.
- **Keeping the older rule whole when anything is left.** Both sentences would then be delivered with no word on which one applies. That is the state ADR-0782 ended.

## Verification

Measured on 2026-12-28 with `claude-opus-5-6` at low effort, in the source tree. Every whole supersession the two stores held by then (4 in lervo, 23 in axli) was asked again with this contract, one answer each:

| Outcome        | Pairs |
| -------------- | ----- |
| Whole          | 14    |
| In part        | 12    |
| Kept as it was | 1     |

- The two rules that had been restored by hand, `rule_1c43daf5` and `rule_d2bb2178`, were asked 5 times each: 10 of 10 answers replace a part and keep the rule.
- An earlier wording of the question gave 8, 18, and 1. It listed sentences the newer rule already asked for, so the question now states the test above.
- One person read the changed answers. The accuracy of the other partial answers is unknown, and one of them (`rule_46c3cf4b856e7aaf52339e70`, axli) may list more than is left.
- In 7 of the 12 partial answers the check named one sentence as both replaced and left to follow. The sentence is then marked as replaced, and the note says that it is replaced only where the two rules differ. In one pair the marked sentences held points the newer rule does not reverse. A mark is a whole sentence; it cannot name half of one.
- Not measured: the installed product. The number of stale rules delivered there, before and after, is recorded in pli_e982544680e197a1c32cd9d8.

This decision does not compare rules already in force with each other or with the current state of the project. That is the next step of the same record.
