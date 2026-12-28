# ADR-1068: Review the rules in force, and end what is over

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (the catalog carries whole texts up to 256 KiB, never a cut one), [ADR-0710](0710-close-held-captures-a-stored-rule-covers-or-that-only-settle-one-piece-of-work.md) (the held review reads each rule whole), [ADR-0729](../../store/0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (no rule goes dormant or is retired because its scope matched nothing), [ADR-0743](../../store/0743-give-every-owner-rule-an-enforcement-point.md) (a machine refusal is decided again when a sentence of its rule stops or starts to hold), [ADR-0612](../../../execution/providers/admission/0612-choose-models-by-role-from-one-selection.md) (a background call may ask for the provider's strong tier when the route names no model)
Related: [ADR-1063](1063-replace-only-the-sentences-a-later-rule-takes-the-place-of.md) (a part of a rule can be replaced), [ADR-0782](../../store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md) (the conflict check), [ADR-0549](../../../execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) (the learned notice), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#the-rule-review) (The rule review)

## Context

A rule was looked at once, when the owner stated it, against the rules held at that moment. Nothing looked at it again. On 2026-12-28 an audit of the two projects with the most rules found 68 rules in force in lervo and 66 in axli, and none had ever gone dormant in either.

- **Finished requests stayed rules.** lervo's `rule_5185fc20` asks to remove a mode that was removed on 2026-11-25. Since 2026-12-03 it had been delivered 8,278 times.
- **Rules that disagree stood side by side.** axli's `rule_d2bb2178` and `rule_2c71e2fa` contradict each other in part, and both were delivered.
- **The specification described a step that did not run.** `scopeDormancyRequests` and `scopeGoneRequests` decided that a rule was dormant after 60 days without a matching action, or retired when its paths were gone. No product code called them.
- **The classifier read cut texts.** The catalog held the first 2,048 bytes of each rule. A new statement was compared with nothing past that byte.

Cause: only a new statement could change a rule. No step compared the rules in force with each other, or with what the project shows today.

The two unused functions would not have helped. How often a scope matches says nothing of whether the rule still holds: a finished request keeps matching, and a rule about releases can wait months for one.

## Decision

### The resident reviews the rules in force

The knowledge resident gains the step `rule_review`. It has three kinds of question, each a provider session without tools. Once 4 calls have run in a cycle, no further question starts.

1. **Survey.** One session reads every rule in force together, with the day each was stated. It names the pairs that contradict or repeat each other, and the sentences that ask for something that ends. For an ending it states what could be observed when it is over, the date the rule names if any, and up to 4 literal strings the files would hold until then. The survey changes nothing.
2. **Overlap check.** Each pair goes to the conflict check of ADR-0782 and ADR-1063, with the rule stated later as the newer one. A contradiction ends the older rule, or only the sentences it contradicts. A repeat ends the older rule only when nothing of it is left.
3. **Ending check.** Lervo collects facts: the 10 commits and the 4 records of work closed as done that share the most telling words with the sentence, what would end it, and its strings; how many files held each string before the statement and hold it now; and today's date beside the day the rule was stated. Commits and work count from a day before the rule was written down, because the owner speaks first and the change can be committed before the rule about it is. The words only choose what to show. The check is told that a fact shown to it can be about something else. A second session judges from the rule and those facts. It must cite the facts. Lervo ends a sentence only when each cited fact is one it gave, each sentence is in the rule, and the sentence in question is among them. A sentence named both as ended and as remaining remains.

Nothing ends because time passed, and nothing ends on an unknown. A failed read of Git, of the work records, or of an answer is a failure, never an absence of evidence.

### Who answers

A review call asks for the provider's strong tier (`strongModel` of its adapter). The `background` route decides as before: a model the owner named there wins, its effort applies, and a provider without tiers runs its own default. No model ID is written in the review. The other background calls keep the route's model or the CLI's default.

### What ends, and how it comes back

- **A whole rule** that is over becomes `retired` with the new reason `ended`. Its evidence is the digest of the check's answer and of each fact it cited.
- **A part** is recorded in the rule's profile as `endedParts: [{sentences, endsWhen, checkRef}]`. The rule stays in force. Delivery adds the ended sentences to the note of ADR-1063, and a session that holds the rule is told once.
- **The owner's text never changes.** `lervo knowledge rules restore <rule-id>` brings back a whole rule, or drops the ended and replaced parts of one in force. The review then leaves that rule alone until the owner restates it.
- **The owner is told afterwards.** The learned notice names what the review ended and the command that takes it back. When it cannot read what changed in a rule, it says so with the code `rule_profile_unread` and offers no undo. `lervo knowledge rules show` lists the ended sentences and what showed it.

### When a question is asked

| Question | Asked                                                                | Asked again                                                           |
| -------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Survey   | when the rule texts or their notes differ from the last one surveyed | a day after the last survey at the earliest                           |
| Overlap  | once for the two texts                                               | when either text changes and a survey names the pair again            |
| Ending   | when the project shows something                                     | at most once a day, only when the facts differ from those last judged |

A sentence that is already ended or replaced is not asked about, and no evidence is gathered for it. When it holds again, it is judged afresh. A question that failed waits 6 hours, then twice as long each time, up to 7 days. A call the host cannot admit now stops the step and records nothing.

### Which statement is later

The later statement is the owner's present word, so its time must be known. A rule stated into the store has the time of the version that wrote its text. The rules a migration imported share one version. Git's history of their former files gives the bounds of their time. When two times overlap, nothing is decided and the pair is recorded as `order_unknown`.

### The classifier reads whole texts

The catalog carries each rule's whole text with its note, newest first, up to 256 KiB. Past that a rule keeps its title line, and no text is cut. The catalog of lervo was over the former 64 KiB, so its oldest rules had been title lines.

### Machine refusals follow the sentences that hold

A refusal that Lervo decided names the sentences it was decided on, in `decidedOn`. When a sentence ends, is replaced, or holds again, the refusal is dropped from the profile or decided again in the resident's next cycle. A refusal the owner decided stays.

### Dormancy

The two unused functions are removed. A rule becomes `dormant` only when it is imported. `scope_unmatched` and `scope_gone` stay readable in events, and nothing writes them.

## New fields and states

- **`ended`**, a reason of `knowledge.rule.state_changed`. Required: at least one entry in `evidenceRefs`. Privacy: digests only. Failure meaning: an older binary refuses an event with this reason, so the CLI and the resident must run the same release.
- **`endedParts`** on the profile. Privacy: sentences quoted from a rule the store already holds. Failure meaning: absent means no part ended. A malformed one does not parse. An older binary delivers the rule whole.
- **`decidedOn`** on an enforcement. Privacy: digests. Failure meaning: absent means that every sentence held when it was decided.
- **Three host-private files** under `.lervo/state/knowledge/`, each at most 16 MiB: `rule-review.json` (what was asked and answered), `rule-taken-back.json` (what the owner took back, and how far the events were read), and `rule-file-times.json` (the times of the former files). Privacy: rule IDs, digests, and sentences quoted from rules. Failure meaning: a missing file costs reads and provider calls, and changes no decision that is stored.
- **`rule_review`** in `owner_turn_step_failed`. Failure meaning: a question of the review has no answer, and it is asked again as above.

## Where the code is

- **The questions and their answers:** `packages/repository-knowledge/src/knowledge-rule-survey-contract.ts`, `packages/repository-knowledge/src/knowledge-rule-ending-contract.ts`, and `packages/repository-knowledge/src/knowledge-rule-review.ts`, which decides.
- **The step:** `packages/repository-knowledge-runtime/src/knowledge-rule-review-cycle.ts`, with `packages/repository-knowledge-runtime/src/knowledge-rule-review-questions.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-review-ask.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-review-due.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-review-record.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-review-state.ts`, and `packages/repository-knowledge-runtime/src/knowledge-rule-review-write.ts` beside it. `packages/repository-knowledge-runtime/src/owner-turn-capture-work.ts` runs it.
- **What it reads:** `packages/repository-knowledge-runtime/src/knowledge-rule-ending-evidence.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-statement-time.ts`, and `packages/repository-knowledge-runtime/src/knowledge-rule-taken-back.ts`. `packages/repository-knowledge/src/text-relevance.ts` ranks the commits and the work.
- **Who answers:** `packages/repository-knowledge-runtime/src/background-provider-invocation.ts` turns the tier into a model, and `packages/repository-knowledge-runtime/src/instruction-capture-assessment.ts` carries it.
- **Which sentences hold:** `packages/repository-knowledge/src/knowledge-rule-ended-parts.ts`, `packages/repository-knowledge/src/knowledge-rule-told-parts.ts`, and `packages/repository-knowledge-runtime/src/knowledge-rule-holds-now.ts`.
- **The refusals:** `packages/repository-knowledge/src/knowledge-rule-enforcement.ts` holds `decidedOn`. `packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-cycle.ts`, `packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-place.ts`, and `packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-write.ts` decide again.
- **The catalog:** `packages/repository-knowledge/src/durable-instruction-catalog.ts`, which `packages/repository-knowledge/src/durable-instruction.ts` reads.
- **The notice:** `apps/cli/src/learned-notice-rule-profile.ts`.
- **IDs of store requests:** `packages/repository-knowledge/src/knowledge-request-identity.ts`.

## Rejected alternatives

- **Turn the 60-day dormancy on.** It would hide a rule for a rare action and keep a finished one that still matches.
- **Give every rule an end date at intake.** The owner seldom names one, and a guessed date would end a rule on a guess.
- **Keep the CLI's default model, or raise its effort.** The survey of lervo has two known overlaps that are easy to miss. The default model at low effort missed at least one of them in 3 of 3 runs, and other wording or order did not help. At high effort it missed one or both in 3 of 4 runs and took 47 to 52 seconds. The strong tier at low effort missed one in 1 of 4 runs and took 21 to 25 seconds. On axli it missed none in 3 of 3.
- **Let the survey end rules.** Three runs on the same rules named 12, 11, and 16 pairs in lervo, and 21, 23, and 17 in axli. One reading is a list of candidates, not a finding.
- **Compare every pair of rules.** 68 rules make 2,278 pairs, and each new rule adds 68 more.
- **Edit the owner's text.** The text is the owner's word, and an edit could not be told from it.

## Limits

- An overlap the survey does not name is not checked until the rules change and a later survey names it.
- The conflict check can quote more than the conflict. In 3 of 10 contradictions one reader checked, the quoted sentence also held a point that was not contradicted. That point leaves with the sentence, and the restore command brings it back.
- Where the first look finds a pair's order unknown, the pair is not asked again while both texts stay.
- A whole rule ends when the check names nothing that remains. A request the check overlooked leaves with the rule, and the restore command brings it back.
- The facts are chosen by shared words. A commit or a record of work in another language than the rule is found only through a word or a string both hold. Merges are left out, and a rule written down more than a day after the change it asks for can miss that change.
- An ending is looked at once a day, in the background, and reads only the commits since the last look. The first look, or one after a rewritten history, reads all since the statement: 0.3 seconds over 9,833. A commit that ranked below the first ten does not come back later.
- One survey can miss a pair that another names, so one pass does not settle everything.
- When the review ends a rule, sentences that rule had replaced in an older one hold again unless the same check covers them. A statement records those as `returnedParts`; the review does not.
- Between the change of a part and the resident's next decision, a rule can lack its machine refusal. After a later rule is restored, a refusal can rest on a replaced sentence for the same time.

## Verification

The effect is measured in the installed product, on lervo and axli, with the rules that the audit of 2026-12-28 listed: how many rules or sentences that are over or contradicted are still delivered, before and after. Until that is recorded here, the effect in the installed product is unknown.

On 2026-12-28 this build ran once on a copy of both stores and repositories, with the real provider. Before it, every listed entry was delivered whole. "Settled" means merged, replaced in part, or ended in part.

| Project | Listed entries | Settled | Not settled                                                                                                                                                                    |
| ------- | -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| lervo   | 4              | 2       | 1 repeats a newer rule but holds a sentence that rule lacks; 1 was checked and judged not over                                                                                 |
| axli    | 9              | 6       | 1 repeats a newer rule but holds sentences that rule lacks; 1 had been restored after a replacement, so it is not asked; 1 waits on a review by the owner that no record shows |

The review took 5 working cycles in each project, and the last 10 found nothing to ask. This is one run on copies: how much a second survey adds is not measured.
