# ADR-0707: Store an owner's amendment of one clause, backed by the rule it amends

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (the fidelity check compares a rule with the owner's words alone)
Amended by: [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) (the check also reads the owner's earlier messages, so it no longer reads the new words alone)
Amended by: [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md)
Related: [durable-instruction intake](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md), issue #830 (a classifier's `replaces` list deleted unrelated rules)

## Context

On 2026-12-03 the owner changed one clause of the craft standard rule, `rule_63422dba`, by asking in the app to change its window-shadow clause so menus take the menu shadow. The agent submitted the rule with only that clause rewritten. Lervo held it as `owner_words_unmatched` with `cross_check_disagreed` and `replacement_not_named` (`kcap_76490153`, `pli_42e64c62`). Two checks stopped it:

1. **The rule did not name `rule_63422dba`.** Since issue #830 a listed rule is deleted only when the new rule's text names its ID. Owners rarely write IDs, so the rule was planned as an addition beside the one it amends.
2. **The check judged the whole rule against the new words.** The new words state one change. The other ten clauses and the title are the owner's earlier words, which the check is not told belong to the rule being changed. Under ADR-0561 it may agree only when the rule states what the owner said, so it disagreed.

## Decision

1. **A rule that keeps an older rule's title amends that rule, and that names it.** When the new rule declares `replace`, lists an older rule, and its title is the older rule's title word for word, the older rule is replaced as if its ID were named. An unrelated rule does not carry another rule's title, so the issue #830 guard still holds for the classifier's list alone.
2. **The check is shown the amendment clause by clause.** When a new rule keeps clauses of exactly one replaced rule that the owner stated (`authority: explicit_user`), the check request carries `amends`. An inferred rule's clauses were never the owner's words, so an amendment of one is checked against the new words alone. The replaced rule is compared whole, as planning reads it from the store or the rule folder. The catalog's 2 KiB excerpt would cut a long rule, and its missing tail would look like clauses the amendment added. The rule's title, its statement split into sentences and into clauses at semicolons outside brackets, and its exceptions are compared as exact text with the replaced rule's. `unchangedClauses` are the replaced rule's own text, kept word for word. `changedClauses` pairs each run the new rule rewrites, adds, or drops with what the replaced rule said there. The comparison is of text, never of meaning: a clause reworded in any way is changed.
3. **The earlier rule backs what is unchanged, and the new words back every change.** The check needs no backing in the new words for an unchanged clause or the unchanged title. It agrees only when the owner's new words state every changed clause, and every change the new words make is among them. Otherwise it disagrees with `amendment_change_unstated`, and the rule is held as before.

A rule that keeps clauses of no replaced rule, or of more than one, is no amendment: it is checked against the new words alone, as before.

## Consequences

- An owner can change one clause of a rule in a few words, and Lervo stores the whole rule with that clause changed, replacing the old one.
- An agent cannot slip an unrelated change into an amendment. A clause it rewrote is shown to the check as changed and must be stated in the owner's new words.
- Each sentence's source on this Mac is still labelled against the new words only. A clause kept from the amended rule is labelled `checked_wording`, not as the owner's earlier words. Carrying the amended rule's labels over is a separate change.

## Verification

- Replaying the 2026-12-03 words against `rule_63422dba` finds one changed clause, the window-shadow one, and eleven unchanged ones including the title. Intake replaces `rule_63422dba` with the amended rule, whose text names no rule ID.
- The same amendment that also rewrites "windows sit centered" shows two changed clauses to the check. The second is not in the owner's words, so the rule is held and `rule_63422dba` stays.
- On the code before this change, the replay is held.
- An amendment of the same rule stored as `inferred` gets no `amends` and is held.
- A Korean rule longer than 2,048 bytes, with one clause changed, shows exactly one changed clause to the check, and intake replaces it.
