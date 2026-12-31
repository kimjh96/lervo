# ADR-1050: Give every session the rules its words are judged by, whatever act their scope names

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (which rules the built set holds), [ADR-0856](0856-bring-an-action-rule-only-at-the-acts-it-governs-and-at-the-hand-over-that-decides-them.md) (a decision made in words alone), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#rules-for-every-action)
Related: [ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md), [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md), pli_559d6eea87f5887062de9ae6, pli_1c40903628c2a994cca0294b

## Context

[ADR-0852](../0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) asks that no confirmed break is of a rule the session did not hold before it. Counted in the installed CLI 0.106.7, 3 of the 19 confirmed breaks of owner rules were of a rule the session had not received, and 1 more is unknown. All 4 were of one rule, `rule_d098c545283181c154148998`, and all 4 were broken in a message.

The cause is that two parts of Lervo disagree about when a rule applies:

- **Delivery** follows the rule's scope. That rule names `assign` and `review`, so it came only at those acts. `knowledgeRuleRepositoryWide` left every rule with a scope out of the set each session receives at its start.
- **The judgment** follows the rule's enforcement points ([ADR-0743](../0743-give-every-owner-rule-an-enforcement-point.md)). The rule has a `turn_words` point, so the line check at each tool call judged the agent's messages against it, whatever the call did. It also has a `tool_call` point, so `Stop` judged a turn against it only when the turn ran a command or one of its acts selected the rule.

A sentence has no act before it at which the rule could arrive. ADR-0856 knew this and left such a decision to the judgment at `Stop`, which is after the break. On 2026-12-27, 46 of the 69 active rules had a narrower scope, and 6 of the 46 were judged in words. Any of the 6 could be broken the same way.

## Decision

**A rule that is judged in words belongs to every session.** A rule in force whose enforcement profile has a `turn_words` point joins the built set of ADR-0719, whatever its scope names. Each session receives it in full at its start, and it is judged as before. The test is the profile's point, never a list of rules.

- **Its scope still holds an act.** An action or a write that the rule's scope selects is denied with the rule's text until the session has it, as before, for an active rule that is not a reference. After a start that delivered the set, nothing is left to deny.
- **Its writes are still checked.** The running turn's record keeps checking a write against each rule its scope selects, these rules included.
- **A set kept by an earlier release is built again.** The kept file's schema version is 2. A hook reads a file of version 1 as `invalid`, builds the set from the store, and writes it. Each project on the host records one `repository_rule_set_missed` entry for that, once per upgrade.

The code is `knowledgeRuleWordsJudged` in `packages/repository-knowledge/src/knowledge-rule-enforcement.ts`, the set in `packages/repository-knowledge/src/knowledge-repository-rule-set.ts`, and the hold in `packages/repository-knowledge/src/knowledge-delivery-candidates.ts`.

### What "outside its scope" means

ADR-0852 also counts deliveries at acts outside a rule's scope. A rule judged in words governs the agent's words, and an agent may write a message at any time. Its delivery at a session's start is therefore within what it governs. The count stays as it was for every other rule: a rule for an action, brought at a call whose only kind is `read`.

## Criteria and denominators

Read from the `lervo` project's records of ADR-0853 and the turn judgments of ADR-0738. Neither window is a full UTC day: 0.106.7 was installed for 13.2 hours, 2026-12-27T07:32:00Z to 20:45:45Z, and the 0.107.0 window is its first 64 minutes, to 21:50:00Z. The two windows are too different in length to compare.

| Measure                                     | 0.106.7                      | 0.107.0, first 64 minutes | Target |
| ------------------------------------------- | ---------------------------- | ------------------------- | ------ |
| Confirmed owner rule breaks, rule not held  | 3 of 19; 1 more unknown      | 0 of 1                    | 0      |
| Breaks found by grading writes made earlier | 8 graded, 5 stand on reading | 0 graded, to 21:28Z       | 0      |
| Writing turns with a rule recorded missing  | 53 of 186                    | 4 of 21                   | falls  |
| Rules brought whole outside their scope     | 0 of 4,470                   | 0 of 426                  | 0      |

Limits of these numbers:

- **One break** is one rule in one turn, however many of its sentences or calls broke it. The one break of the 0.107.0 window was found in a call and in a message. The reviewer counted the unknown break of 0.106.7 as received; this record keeps it unknown.
- **Graded writes.** In 0.106.7, 50 turns gave 771 pairs of a write and a rule that came after it: 8 broken, 702 not, 61 unknown. In 0.107.0, 3 turns gave 50 pairs: 0 broken, 49 not, 1 unknown. Two votes of the same model graded each pair. This record's author read the 8 and kept 5, one of them arguable. Neither proves a break or a lower bound.
- **Outside scope.** Lervo itself gives each call its kind, so 0 shows that selection follows the classification, not that the classification is right. In 0.106.7 the kind was unknown for 8 of the rules.
- **Not in the 19.** 14 other breaks of the 0.106.7 window were not of owner rules: 10 of Lervo's requirement to record promises and 4 of agent instructions. Lines found broken in a commit, 186 in 0.106.7 and 12 in 0.107.0, carry no record of whether the rule was held, so that is unknown.

In these windows the target of 0 was not met. This decision removes the cause of the first row. The second and third rows have another cause, below.

### The installed build, 2026-12-29 and 2026-12-30

Read on 2026-12-30 in the `lervo` project. The release that carries this decision was installed by 2026-12-28T10:05Z, and later ones after it, up to 0.111.5. Counted by pli_559d6eea87f5887062de9ae6 and pli_1c40903628c2a994cca0294b.

| Measure                                               | Window (UTC)                         | Result                                      | Target |
| ----------------------------------------------------- | ------------------------------------ | ------------------------------------------- | ------ |
| Confirmed owner rule breaks, rule not in the context  | 2026-12-28T10:05 to 2026-12-30T08:00 | 0 of 64 read; 15 of 79 unknown              | 0      |
| The same before this decision was installed           | 2026-12-27T00:00 to 2026-12-28T10:05 | 2 of 23 read; 18 of 41 unknown              | 0      |
| Breaks found by grading writes made before their rule | 2026-12-29T09:40 to 2026-12-30T09:40 | 2 of 230 pairs, in 1 of 32 turns; 1 unknown | 0      |
| Writing turns with a rule recorded missing            | 2026-12-29, the whole day            | 42 of 493                                   | falls  |
| Rules brought whole outside their scope               | 2026-12-29T08:00 to 2026-12-30T08:00 | 0 of the 107 whose scope names an act       | 0      |

- **How a reached rule is counted.** The rule's own text must stand in the transcript between the context's last emptying and the broken words. An earlier count read the time of each delivery instead and took a rule given at launch for lost at the next emptying. That rule stands in the system prompt, which an emptying does not remove. Its figures, 11 and 10 breaks a day without their rule, are withdrawn. A break whose session has no transcript left is unknown.
- **The two graded breaks** are of `rule_26281f8c` and `rule_f6dcd179`, in one shell write. The first rule came 15 seconds after the write and the second 26 seconds after it. The second break was corrected 57 seconds after the write. The first was not corrected in its turn: a bare limit of 4,096 records in `packages/repository-knowledge/src/document-freshness-assessment-store.ts`. The line stood in that file before, and the write moved it into a new function. 4 late turns have no transcript, 2 had written nothing the grading reads, and both votes come from one model.
- **Writing turns with a rule missing** were 90 of 274 on 2026-12-24, 132 of 298 on 2026-12-26, 91 of 324 on 2026-12-27, and 73 of 421 on 2026-12-28. 32 of the 34 late turns read here had a context that was emptied before the write.
- **Outside the scope.** 1,053 rules were brought whole. 946 of them have a scope that names no act, so this count cannot find them outside it.
- **Not met.** The first row found no such break among the 64 it could read, and says nothing of the other 15. The third row does not meet its target: the order of ADR-0886, a possible write before its rules, still lets a break through.

### The criterion for a write before its rule, from 2026-12-30

The target of 0 in the third row was not met, and the product owner changed it on 2026-12-30 (`pli_559d6eea87f5887062de9ae6`). The order of ADR-0886 stays. The criterion is now: **of the breaks made by a write that came before its rule, 0 are left uncorrected when the turn ends.**

- **Result for the day above: at least 1 and at most 2 of 230 pairs, not met.** The 1 is `rule_26281f8c0532b97305b79591`: two limits, 4096 and 256, stood without a name in one function of `packages/repository-knowledge/src/document-freshness-assessment-store.ts`. The other pair is unknown. It is `rule_9936d27281e12b4a2528e9f9` on the same write, one grader read a break and one could not tell, and its line still stands: `readDocumentFreshnessAssessments` in that file gives an empty list for answers it could not read. The 15 and 18 unknown breaks of the first two rows and the 946 rules of the last one stay outside what these counts can tell.
- **Why the order stays.** Holding a first write until its rules arrive costs a refused and repeated call each time. Whether it would have prevented the break that was left is not known, because its lines also stood after their rule had come and through the commit.
- **Why no check named those lines** (`pli_8fd7ce45b08627354203ee80`). A line that a commit only moved is context to the commit's check, by [ADR-0968](../turn-judgment/0968-judge-what-a-commit-wrote-and-send-its-breaks-back.md). Asked 5 times as it is, that check never named either limit; asked 5 times with moved lines read as written, it named both in 4. The check at the turn's end never asked: `rule_26281f8c0532b97305b79591` is checked at review alone, as 39 of the 69 rules in this repository are.
- **Counted again without ADR-1067's wait: 0 of 216 pairs left, met for that day** (`pli_04f6e4fd557dc942f56a494b`). The day is 2026-12-30T14:42Z to 2026-12-31T14:42Z, on 0.111.7 to 0.111.9. 37 of the 477 turns that wrote had a rule come late, and all 37 were graded. The graders agreed that 210 pairs are no break and left 6 unknown. The author of this record and then a second reader each opened those 6. 5 are no break. In the last one the check of ADR-0968 named three values without a name in a script, and the same turn named them (`164ac621eb`, on a branch that was later deleted), so nothing was left when it ended. The graders are two votes of one model, and nobody else read the 210. One day does not say how often a late rule leaves a break, nor that removing the wait changed anything.

## What this does not change

**A shell command's first write can still come before the rules for editing.** All 5 graded breaks that stand were writes by a shell command. `apps/cli/src/terminal-shell-writes.ts` selects no rule for a statement Lervo does not model unless the same command commits; the rules come at the next look, up to 10 seconds later, or before the commit. ADR-0886 chose this order knowingly. `pli_6a36215ae7bfe71b7a1c337c` holds this cause, and first counts which turns a remedy would cover and what it would cost a session that only reads.

## Consequences

- A session's start grows by the 6 rules: 2,939 characters beside the 11,915 of the 23 rules with no narrower scope, as counted on 2026-12-27. By that count the set still fits in two of the four parts.
- The parts' heading says the rules apply to every action. For these 6 the rule's own text says when it applies.
- A hosted session and Codex receive the same set by the routes ADR-0719 and ADR-0728 give them, so the change reaches them without a provider branch.
- `Stop` judges one more kind of turn against a rule that has both a `turn_words` and a `tool_call` point: a turn whose only acts are file tool writes outside the rule's scope. The judgment counts the whole set as delivered once a turn acted, and the rule is now in the set. The session holds the rule by then, so the judgment is fair. Two of the 6 rules have both points, `rule_4506ba89347d1c01582d2042` and `rule_d098c545283181c154148998`. A turn with no act is still not judged against such a rule at `Stop`, and a turn that ran a command still is.
- A new rule judged in words joins the set when its profile is stored. Until then it is delivered by its scope.

## Alternatives not taken

- **Bring the rule before a message.** No provider hook runs before an agent writes a sentence.
- **Judge a narrower rule's words only after its act.** The rule would then go unchecked in the messages that broke it.
- **Remove the scope of the 6 rules.** Their scope is right for the acts it names, and the next rule judged in words would have the same gap.

## Verification

- `packages/repository-knowledge/test/knowledge-repository-rule-set.test.ts`: which rules belong to the set.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: the start sends such a rule in full; an act or a write its scope selects is held until the session has it; a read, a dormant rule, and a reference rule hold nothing.
- `packages/repository-knowledge-runtime/test/repository-rule-set-file.test.ts`: a set of the earlier version is not read as current.
- `apps/cli/test/turn-judgment-rules.test.ts`: a turn whose only act is a file tool write outside such a rule's scope is judged against it at `Stop`; a turn with no act is not.
- `apps/cli/test/terminal-turn-rules.test.ts`, `apps/cli/test/written-rules-at-start.test.ts`, `apps/cli/test/terminal-rule-part-hook.test.ts`, and `apps/cli/test/hosted-session-block.test.ts`: the turn's record, the start's parts, and the hosted block.
- Twelve defects were planted in the changed code. The first tests missed 4 of them, all in which acts hold; with the added tests all 12 fail a test.
- The installed build: the [table above](#the-installed-build-2026-12-29-and-2026-12-30).
