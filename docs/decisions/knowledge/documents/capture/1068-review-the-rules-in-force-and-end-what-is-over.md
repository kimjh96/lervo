# ADR-1068: Review the rules in force, and end what is over

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0702](0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (the catalog carries whole texts up to 256 KiB, never a cut one), [ADR-0710](0710-close-held-captures-a-stored-rule-covers-or-that-only-settle-one-piece-of-work.md) (the held review reads each rule whole), [ADR-0729](../../store/0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (no rule goes dormant or is retired because its scope matched nothing), [ADR-0743](../../store/0743-give-every-owner-rule-an-enforcement-point.md) (a machine refusal is decided again when a sentence of its rule stops or starts to hold), [ADR-0612](../../../execution/providers/admission/0612-choose-models-by-role-from-one-selection.md) (a background call may ask for the provider's strong tier when the route names no model), [ADR-1063](1063-replace-only-the-sentences-a-later-rule-takes-the-place-of.md) (what a finished rule replaced stays replaced)
Related: [ADR-0782](../../store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md) (the conflict check), [ADR-0549](../../../execution/applications/0549-tell-the-owner-what-lervo-learned-after-development.md) (the learned notice), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#the-rule-review) (The rule review)

## Context

A rule was looked at once, when the owner stated it, against the rules held at that moment. Nothing looked at it again. On 2026-12-28 an audit of the two projects with the most rules found 68 rules in force in lervo and 66 in axli, and none had ever gone dormant in either.

- **Finished requests stayed rules.** lervo's `rule_5185fc20` asks to remove a mode that was removed on 2026-11-25. Since 2026-12-03 it had been delivered 8,278 times.
- **Rules that disagree stood side by side.** axli's `rule_d2bb2178` and `rule_2c71e2fa` contradict each other in part, and both were delivered.
- **The specification described a step that did not run.** `scopeDormancyRequests` and `scopeGoneRequests` decided that a rule was dormant after 60 days without a matching action, or retired when its paths were gone. No product code called them.
- **The classifier read cut texts.** The catalog held the first 2,048 bytes of each rule. A new statement was compared with nothing past that byte.

Cause: only a new statement could change a rule. No step compared the rules in force with each other, or with what the project shows today.

The two unused functions would not have helped: a finished request keeps matching, and a rule about releases can wait months for one.

## Decision

### The resident reviews the rules in force

The knowledge resident gains the step `rule_review`. It has three kinds of question, each a provider session without tools. Once 4 calls have run in a cycle, no further question starts.

1. **Survey.** One session reads every rule in force together, with the day each was stated. It names the pairs that contradict or repeat each other, and the sentences that ask for something that ends. For an ending it states what could be observed when it is over, the date the rule names if any, and up to 4 literal strings the files would hold until then. The survey changes nothing.
2. **Overlap check.** Each pair goes to the conflict check of ADR-0782 and ADR-1063, with the rule stated later as the newer one. A contradiction ends the older rule, or only the sentences it contradicts. A repeat ends the older rule only when nothing of it is left.
3. **Ending check.** Lervo collects facts: the 10 commits and the 4 records of work closed as done that share the most telling words with the sentence, what would end it, and its strings; how many files held each string before the statement and hold it now; and today's date beside the day the rule was stated. Commits and work count from a day before the rule was written down, because the owner speaks first and the change can be committed before the rule about it is. The words only choose what to show, and the check is told that a fact can be about something else. A second session judges from the rule and those facts. It must cite the facts, and put every sentence of the rule in one of three lists: ended, remaining, or asking for nothing. Lervo ends a sentence only when each cited fact is one it gave, each sentence is in the rule, and the sentence in question is among the ended ones. A sentence named as ended and as remaining remains. The whole rule ends only when nothing remains and no word of it is outside the lists. A sentence in no list was not judged, so it is still delivered.

Nothing ends because time passed, and nothing ends on an unknown. A failed read of Git, of the work records, or of an answer is a failure, never an absence of evidence.

### Who answers

A review call asks for the provider's strong tier (`strongModel` of its adapter). The `background` route decides as before: a model the owner named there wins, its effort applies, and a provider without tiers runs its own default. No model ID is written in the review. The other background calls keep the route's model or the CLI's default.

### What ends, and how it comes back

- **A whole rule** that is over becomes `retired` with the new reason `ended`. Its evidence is the digest of the check's answer and of each fact it cited.
- **A part** is recorded in the rule's profile as `endedParts: [{sentences, endsWhen, checkRef}]`. The rule stays in force. Delivery adds the ended sentences to the note of ADR-1063, and a session that holds the rule is told once.
- **What a finished rule replaced stays replaced.** Its task is done because the owner got what it asked for, and the older sentence would ask to undo that. So a part of an older rule still counts as replaced when the later rule is `retired` as `ended`. When the later rule is superseded, or retired by the owner, the older sentence holds again as ADR-1063 decides. The learned notice then names each older rule whose sentences the review brought back.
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

- **`ended`**, a reason of `knowledge.rule.state_changed`. Required: at least one entry in `evidenceRefs`. Privacy: digests only. Failure meaning: `rules show` of an older binary gives the reason as `unknown`. 0.108.1 read a store with such an event in `rules`, `rules show`, `lint`, and `doctor`, and `rules restore` brought the rule back. Its hooks and its resident were not run on one. An older binary also counts what the ended rule had replaced as in force again.
- **`returned`** and **`profileUnread`** on a notice entry of the review, and **`textUnread`** on a stored rule whose title could not be read (`rule_text_unread`). Privacy: rule IDs and flags. Failure meaning: absent from an older CLI.
- **`endedParts`** on the profile. Privacy: sentences quoted from a rule the store already holds. Failure meaning: absent means no part ended. A malformed one does not parse. An older binary delivers the rule whole.
- **`decidedOn`** on an enforcement. Privacy: digests. Failure meaning: absent means that every sentence held when it was decided.
- **Three host-private files** under `.lervo/state/knowledge/`, each at most 16 MiB: `rule-review.json` (what was asked and answered), `rule-taken-back.json` (what the owner took back, and how far the events were read), and `rule-file-times.json` (the times of the former files). Privacy: rule IDs, digests, and sentences quoted from rules. Failure meaning: a missing file costs reads and provider calls, and changes no decision that is stored.
- **`rule_review`** in `owner_turn_step_failed`. Failure meaning: a question of the review has no answer, and it is asked again as above.

The files are listed in [the rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#where-the-reviews-code-is).

## Rejected alternatives

- **Turn the 60-day dormancy on.** It would hide a rule for a rare action and keep a finished one that still matches.
- **Give every rule an end date at intake.** The owner seldom names one, and a guessed date would end a rule on a guess.
- **Keep the CLI's default model, or raise its effort.** The survey of lervo has two known overlaps that are easy to miss. The default model at low effort missed at least one of them in 3 of 3 runs, and other wording or order did not help. At high effort it missed one or both in 3 of 4 runs and took 47 to 52 seconds. The strong tier at low effort missed one in 1 of 4 runs and took 21 to 25 seconds. On axli it missed none in 3 of 3.
- **Let the survey end rules.** Three runs on the same rules named 12, 11, and 16 pairs in lervo, and 21, 23, and 17 in axli. One reading is a list of candidates, not a finding.
- **Compare every pair of rules.** 68 rules make 2,278 pairs, and each new rule adds 68 more.
- **Edit the owner's text.** The text is the owner's word, and an edit could not be told from it.

## Limits

- An overlap the survey does not name is not checked until the rules change and a later survey names it.
- The conflict check can quote more than the conflict. In 3 of 10 contradictions one reader checked, the quoted sentence also held a point that was not contradicted. In the two runs below, the check named the replaced sentence as also remaining in 11 of 12 partial replacements, such as "Answer questions, and act only when instructed." The sentence is one unit, so Lervo cannot mark the contradicted half alone. Delivery therefore gives the whole text and says that the later rule applies "wherever the two differ", and the other half still reads as the owner wrote it.
- Where the first look finds a pair's order unknown, the pair is not asked again while both texts stay.
- A request the check puts in the wrong list, as ended or as asking for nothing, leaves with the rule, and the restore command brings it back. In the runs below no rule ended whole, so that path has no real answer on record.
- The facts are chosen by shared words. A commit or a record of work in another language than the rule is found only through a word or a string both hold. Merges are left out, and a rule written down more than a day after the change it asks for can miss that change.
- An ending is looked at once a day, in the background, and reads only the commits since the last look. The first look, or one after a rewritten history, reads all since the statement: 0.3 seconds over 9,833. A commit that ranked below the first ten does not come back later.
- One survey can miss a pair that another names, so one pass does not settle everything.
- Between the change of a part and the resident's next decision, a rule can lack its machine refusal. After a later rule is restored, a refusal can rest on a replaced sentence for the same time.

## Verification

The effect is measured in the installed product, on lervo and axli, with the rules that the audit of 2026-12-28 listed: how many rules or sentences that are over or contradicted are still delivered, before and after. Until that is recorded here, the effect in the installed product is unknown.

On 2026-12-28 this build ran once on a copy of both stores and repositories, with the real provider. Before it, every listed entry was delivered whole. "Settled" means merged, replaced in part, or ended in part.

| Project | Listed entries | Settled | Not settled                                                                                                                                                                    |
| ------- | -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| lervo   | 4              | 2       | 1 repeats a newer rule but holds a sentence that rule lacks; 1 was checked and judged not over                                                                                 |
| axli    | 9              | 6       | 1 repeats a newer rule but holds sentences that rule lacks; 1 had been restored after a replacement, so it is not asked; 1 waits on a review by the owner that no record shows |

The review took 5 working cycles in each project, and the last 10 found nothing to ask. How much a second survey adds is not measured.

A second run on new copies, after the answer got its third list, settled 1 of 4 in lervo and the same 6 of 9 in axli. The rule on the retrieval context mode stayed in lervo: the check answered "ended" but listed every sentence as remaining, and Lervo ends nothing on such an answer. The result varies between runs, and two runs do not say by how much.
