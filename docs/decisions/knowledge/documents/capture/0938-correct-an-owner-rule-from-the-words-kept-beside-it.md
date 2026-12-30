# ADR-0938: Correct an owner rule from the words kept beside it

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0809](0809-take-an-owner-rules-content-from-cited-canonical-document-sections.md) (a restated rule's candidate names the rule it restates), [ADR-0707](0707-store-an-owner-amendment-of-one-clause-backed-by-the-rule-it-amends.md) (a correction may replace a rule its text does not name), [ADR-0376](../../semantics/0376-install-reviewed-durable-instruction-intake.md) (the intake request may also name the rule it corrects), [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (words kept beside a rule may support a correction of it after the queue has dropped them), [ADR-0545](0545-apply-owner-stated-rules-without-a-review-command.md) (a waiting correction whose rule is no longer in force is settled without a rule commit)
Related: [durable-instruction intake](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#correcting-a-rule-from-its-kept-words), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md#restating-a-diverged-rule)

## Context

A model writes an owner rule's text from the owner's words, and an independent check compares the two before the rule is stored. The check can miss an error. On 2026-12-24 two readings of the 52 rules on this Mac that still had their words beside them agreed that five misstate those words: two are narrower and three are wider. Five more divided the readers, and four could not be judged. In one, the owner said that the agent makes every decision, and the stored rule covers product decisions only.

Lervo could not correct such a rule. Intake takes quotes only from the messages of the last seven days (`findOwnerTurns`), so older words were refused with `owner_words_not_found`. The words were still on the Mac: each rule's private source, `rule-sources/<rule-id>.json`, keeps them for as long as the rule lives. The owner would have had to say the same thing again.

Finding the words was not enough. A rule replaces another only when its text names that rule or keeps its title (issue #830, ADR-0707). A corrected title does neither, so the misstated rule would have stayed in force beside the corrected one. The restatement of ADR-0809 had the same defect: it was planned as a replacement, but its candidate did not record that, so an apply that planned again kept the old rule whenever the title changed.

## Decision

1. **A request names the rule it corrects.** The intake request takes `corrects`, one rule ID. The quotes in `ownerWords` are then looked up in the words kept beside that rule, whatever their age, and nowhere else. Matching is the same: whole sentences, word for word. The words of one rule therefore never support a correction of another. Without `corrects`, intake looks only at the kept turns of the last seven days, as before.

2. **Every kept word is used, not only the quoted one.** Grounding and the check receive all the words kept beside the rule. A quote selects the rule; it cannot narrow what the owner said. The check is told that the words may be less than the whole message (`ownerTextOmitted`), because a source can hold quotes only.

3. **Grounding is told what is wrong.** Its request is the owner's words. Two notes stand beside them as prior turns: the rule's present text, and the agent's `request`. An ordinary intake never gives the agent's request to grounding, because an agent's report of the owner's words was once taken for the words (pli_63203b82). Here the same words already produced the wrong text once, so without the notes the same answer is likely. The note says that it is an agent's claim and adds nothing to the rule. The check does not receive the claim, so the claim cannot support a clause.

4. **The check judges the correction against the words.** It receives the present rule as `corrects`, not in `replaces`: the owner's words need not mean to end a rule that came from them. When the two rules share a clause, `amends` lists the clauses that change (ADR-0707). The check disagrees with `correction_unbacked` when a change states, drops, softens, or strengthens something the words do not support. It disagrees with `correction_drops_earlier_words` when the present rule had itself replaced an earlier one, and the correction loses a clause that may rest on the earlier rule's words.

5. **The words keep their time.** The correction is dated by the messages in the source, so a rule the owner stated later still wins. A correction that conflicts with one is held with `later_owner_words_kept`, and the rule stays as it is. The owner can also say more while a checked correction waits, so each apply compares the times again (decision 9).

6. **Only the named rule is replaced.** Whatever rules the classifier lists are ignored. The candidate carries `restates`, the path of the replaced rule, and the apply reads it there. The restatement of ADR-0809 now records the same field, which removes its defect. A candidate is valid only when `restates` is a generated rule, is not its own target, and is listed in the instruction's `replaces`.

7. **A correction that would not replace the rule is refused.** The rule it names stays in force in each case:
   - `corrected_rule_not_in_force` (`not_stored`): the named rule is not in force.
   - `restatement_unchanged` (`not_stored`): the words gave the same rule again.
   - `restates_another_rule` (`held`): the words gave a rule that is already in force under another ID.
   - `restated_rule_not_replaced` (`held`): the present rule would stay beside the new one, such as when the scope differs.
   - `correction_not_queued` (`not_stored`): grounding or the check could not run. The background queue keeps words, not the rule they correct, so the agent submits it again.
   - `restates_inactive_rule` (`held`): the words gave a rule that was ended before. Only new words of the owner's bring one back. The store knows a rule it holds as dormant, superseded, or retired; a rule that was a file is known by a commit that HEAD reaches. The restatement of ADR-0809 is held for the same reason.

8. **The new rule keeps the old rule's source.** Its words, messages, and times are copied unchanged. A sentence that both texts contain keeps its label. A new sentence is the owner's only when it is in the kept words. Cited sections are kept as well, unless the request names others.

9. **A waiting candidate is asked again at each apply.** An apply can wait, such as for a branch or a pending commit, while the owner retires the rule or another correction replaces it. Each apply plans again on the rules as they are. A candidate with `restates` is settled without a rule when the rule it restates is no longer in force (`restated_rule_not_in_force`) or when its own rule was ended meanwhile (`restates_inactive_rule`). It is also settled without a rule when later words stand against it:
   - `later_owner_words_kept`: the owner has since stated a rule it would replace in later words, such as the restated rule itself, ended and then said again.
   - `later_owner_words_unchecked`: a rule the owner stated after the correction's words is in force, dormant, or itself waiting to be applied, and the check of this correction was not given it. Whether the two conflict is then unknown, and unknown never passes. Because a waiting rule counts too, the rules in force are the same in whichever order the queue is applied. The agent submits the correction again once the later rule is in force, and its new check reads that rule.

   The candidate therefore keeps `restatedWords`: `saidAt`, the time of its words, and `checkedLater`, the IDs of the later rules whose text the check was given. A list of IDs is used rather than the time of the check, because a rule said before the check may itself have been waiting then. When the same correction is checked again while it waits, the newer record, with what that check was given, takes the older one's place in the store; in files both wait, and the correction comes into force once, whichever is taken first.

   A candidate settled in any of these ways leaves the queue, and an effect notice says why. An intake that meets this reports `not_stored`. Its source is forgotten, unless another waiting candidate or a dormant rule still needs it. When the store changes between that plan and the write, the writer refuses with `knowledge_write_raced`; the candidate stays queued and the next cycle plans it again.

10. **A rule stated again takes the newest words and their time.** The owner can state a rule that is already in force. The rule's text does not change, but later words win, so its source must know them. Once the independent check agrees that the new words say the rule, the source keeps them with their time beside the words the rule came from, marked `statedAgain`. Only the newest statement is kept, so a source does not grow each time. A correction then has to quote that statement: one that quotes only earlier words is refused with `newest_owner_words_not_quoted` (`not_stored`). A statement that a corrected rule was written from stays with the words it came from.

    Words the background reading calls `covered` carry no rule text, so the reading names the rule in `coveredBy`. The name alone proves nothing: the check compares that rule's own text with the words, and only its agreement dates the rule. Otherwise the words stay covered, and the settled turn keeps why the rule took no new time.

## Options left out

- **Keep every owner message longer.** The seven days bound how much of the owner's private conversation stays on the Mac. The words behind a rule are already kept for the rule's life, and they are enough.
- **Search every rule's words for a quote.** A quote from one rule could then replace another. The request names its rule instead.
- **Let an agent edit the text.** The text would no longer come from the owner's words under an independent check.
- **Correct rules without a request.** A second reading is not proof: the two readings divided on five rules. A resident that rewrites rules on its own reading could make a right one wrong.

## States, privacy, and failure meaning

- A source message may carry `statedAgain`: `beside` when the rule's text came from the earlier words alone, `within` when the text was written again since from these words too.
- New request field `corrects`, new candidate fields `restates` (a generated-rule path) and `restatedWords` (a time or null, and at most 256 rule IDs; valid only with `restates`), and new check-request field `corrects` (`path`, `text`). The new reasons are those listed above. An apply can now answer `not_applied` with a `reasonId`. The new effect notice is `owner_rule_restatement_not_applied`; it carries the candidate, both rule IDs, and the reason, never rule text. There is no new event.
- The capture response gains `coveredBy`, a catalog path or null; a missing or malformed one is null. A settled turn may carry `coveredUnknown`: `covered_rule_unnamed`, `_not_in_force`, `_unconfirmed`, or `_parts_over` (ADR-1063).
- The owner's words stay in the private source and in the transient provider requests, as at intake. The candidate carries only a rule path, rule IDs, and a time; events and exports carry only a rule path.
- A candidate record may be 32 KiB instead of the 16 KiB of ADR-0376, because 256 rule IDs beside a rule's text can pass 16 KiB.
- A candidate stored without `restatedWords` takes the time from its rule's source, and no later rule counts as checked.
- A refusal changes nothing. A source that is missing, or cannot be read, has no words a quote can be found in, and is refused with `owner_words_not_found`.

## Consequences

- A rule that misstates the owner can be corrected at any age, without asking the owner to repeat it.
- A rule with no kept words still needs new words from the owner. On this Mac that was 16 of 68 rules.
- In files, a rule ended earlier is recognised only by its commits. Outside Git, in a shallow clone, or on a branch that never held it, such a rule counts as new.
- The store's record of ended rules is not in the files. After knowledge is restored from the store to files, a rule that was ended in the store and never committed as a file counts as new, so a correction whose words give that rule's text brings it back.
- When more rules were stated after the words than the check can be given, at most 256 with text that fits the catalog, a correction is not applied. It gives `later_owner_words_unchecked` each time, and the rule needs new words from the owner.
- A rule stated again gets no new time when the reading names no rule, as for one that still waits to be applied; when the named rule is not in force, and a dormant one stays dormant; when the time of the new words is no longer known; or when the check disagrees. A correction from the first words can then still replace it.
- On 2026-12-25, 120 of 120 readings of a repeated rule named it and the check agreed with 88; 0 of 60 readings of a changed rule were `covered`.
- When the new words would make the source longer than a private record may be, only their time is kept. No quote can match them, so a correction needs the owner to state the rule once more.
- A CLI from before this decision refuses a candidate with fields it does not know, and then reads no waiting candidate at all. Roll back only when no correction waits.
- An ordinary waiting rule, which replaces nothing by `restates`, is still not compared again at its apply.
- The check remains one model's judgment. This decision makes an error correctable; it does not make the check miss fewer.

## Verification

- `apps/cli/test/knowledge-durable-instruction-correction.test.ts`: a correction from month-old words in a repository and in the knowledge store, the words refused for any other rule, a rule stated again corrected only from its newest words, a hold for later words, the reasons for each stop, and no background queue.
- `packages/repository-knowledge/test/durable-instruction-amendment.test.ts`: the check's request carries the corrected rule and the clauses that change against it.
- `packages/repository-knowledge/test/instruction-capture-contract.test.ts`: a candidate refuses a `restates` that is no generated rule, is its own target, or is not listed as replaced, and a `restatedWords` that is malformed, too long, or beside no `restates`.
- `apps/cli/test/knowledge-durable-instruction-waiting-correction.test.ts`, in a repository and in the store: a waiting correction whose rule was retired, corrected by another, stated again in later words, or whose own rule was ended is settled without a rule; so is one beside a later rule its check was not given, whether that rule is in force or waits too, with the same rules in force in either order, while one whose check was given it is applied; a correction that gives an ended rule is held; the source is kept only when still needed.
- `packages/repository-knowledge-runtime/test/instruction-capture-rule-restated.test.ts`: what a source keeps when its rule is stated again, and what adds nothing.
- `apps/cli/test/owner-rule-correction-fixture.ts`: the rules, kept words, and stand-in answers the correction tests share.
- `apps/cli/test/knowledge-rule-conflict-supersede.test.ts`: the store's writer refuses a restatement when the rules changed after its plan.
- `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`: a restatement with another title replaces the old rule, one that gives an ended rule is held, and one settled without a rule marks the rule it restates; words that state a rule in force again, with its text or only its name, are kept only when the check agrees, and nothing is asked for older ones.
- `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts`: covered words date the named rule in the store, and an older correction is then held.
- `apps/cli/test/instruction-candidate-owner-apply.test.ts`: when the commit of such a replacement fails, the next apply commits the old rule's deletion and does not restore the rule.

In the installed product, the measure is whether a rule whose words are older than seven days is corrected through intake.
