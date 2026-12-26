# ADR-0809: Take an owner rule's content from cited canonical document sections

Status: `accepted`
Decision date: 2026-12-09
Amended by: [ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md) (a rule judged again keeps what the check compared)
Amends: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (the fidelity check also judges a rule against the document sections the owner's words adopt)
Amended by: [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md)
Related: [ADR-0710](0710-close-held-captures-a-stored-rule-covers-or-that-only-settle-one-piece-of-work.md), [durable-instruction intake](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#cited-canonical-sections), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md#cited-section-judgment)

## Context

An owner often states a rule by pointing at a repository document: "follow the module section of the code convention". The obligations are in the section, not in the owner's words.

Intake could not store such a rule. `resolveOwnerRuleSource` (`apps/cli/src/durable-instruction-owner-words.ts`) grounds a rule only on the owner's quoted sentences. The only prior turn grounding sees is the end of the agent reply the owner answered (`durable-instruction-grounding.ts`). The fidelity check compares the rule with the same two texts. A rule that restates the section's obligations therefore states things the owner's words do not, and the check disagrees with it, correctly, as an added obligation. The rule is held. This blocked registering the obligations of the `docs/foundation/code-convention/` topic documents as owner rules.

Copying the section's text into the owner's words is no answer. The copy is not what the owner said, and it drifts from the document. The repository document is canonical (AGENTS.md invariant 4), so a rule that adopts it must follow the document when the document changes.

## Decision

1. **An intake request may cite sections.** The request file takes `citedSections`: one to eight `{path, heading}` entries. `path` is a repository-relative Markdown path outside dot directories. `heading` names one heading, either by its text or by the trailing part of its heading path joined with `>` (`Tests > Split signals`), long enough to match exactly one heading. A section runs from its heading line up to the next heading of the same or a higher level. Intake reads each section from the working tree before any provider call. The cited sections together are bounded at 12 KiB, inside the grounding request's 16 KiB. Refusals return `not_stored`, ask nothing, and store nothing:
   - `cited_section_invalid`: the path is absolute, leaves the repository, names a dot directory, or is not Markdown. The path is judged as written and again where it resolves, symbolic links followed, so a link cannot lead to a file outside the repository or under a dot directory.
   - `cited_section_not_found`: the file is missing or not a regular file, or no heading or more than one matches.
   - `cited_sections_too_large`: the sections are over 12 KiB together, or a cited document is over 512 KiB. The document size is checked before the file is read.
   - `cited_sections_not_queued`: grounding or the check could not run. Background retry keeps only the owner's words, so a rule that needs its sections is not queued. The agent submits it again.

   The owner's quoted words stay required. A citation never stands in for them. It only says which canonical text those words adopt.

2. **Grounding and the check read both.** Grounding restates the rule from the owner's quotes followed by each section, labeled with its path and heading. The fidelity check receives the sections as `untrustedCitedSections`. A section the owner's words adopt, such as by telling agents to follow it, counts as stated by the owner. The check agrees only when the rule states what the owner's words and the adopted sections say together, with nothing added, dropped, softened, or strengthened. New reasons: `cited_section_obligation_added`, `cited_section_obligation_dropped`, `cited_section_obligation_changed`, and `cited_section_not_adopted` (the owner's words do not adopt the section). A disagreement goes through the restate and hold path every other disagreement uses.

3. **The rule keeps the citation, not the text.** The private rule source (`rule-sources/<rule-id>.json`, 0600, Git-ignored) gains `citedSections`: each section's `path`, `heading`, and `contentHash`, the `sha256` of the section text the check agreed with, heading line included. The section text is never stored in the rule source, in events, or in exports. It reaches the provider only inside the bounded, transient grounding and check requests.

4. **A changed section is judged again.** In each resident capture cycle, after the owner's turns and the held review, and while the capture budget has room, Lervo reads the cited sections of every rule in force whose source cites one. A rule is due when a section's current hash differs from the agreed one and from the hash it was last found diverged at. Up to two due rules per cycle are judged with the intake cross-check: the stored rule, the owner's words from its source, and the sections as they are now. The call is governed like an assessment, records usage with `stage: instruction_cited_rejudge`, and counts as one assessment against every capture budget. Outcomes:
   - `agree`: the rule is re-anchored. Each section's `contentHash` becomes its current hash.
   - `disagree` or `unclear`: each changed section is marked `diverged: {contentHash, at, reasonIds}`. A section that is gone is marked with `contentHash: null` and `cited_section_missing`, without a call.
   - A failed call or invalid answer changes no mark. The source records `citedJudgmentFailedAt`, and the rule waits an hour before it is asked again, as a failed held review does. Without the wait, rules whose check always fails would take both slots of every cycle in rule ID order, and the rules after them would never be judged. Any judgment clears the field.
   - A deferred call stops the pass and defers the cycle as a deferred assessment does.

   A diverged rule is not asked about again until its sections change once more. A section that returns to the agreed text loses its mark without a call, and the other sections keep theirs. A rule that leaves force (dormant or retired) is not judged, and its marks clear when its sections next change. Applying a candidate that replaces a rule forgets the replaced rule's source, marks included, so a retired rule is never judged or shown again.

5. **A diverged rule stays in force and is shown.** Retiring a rule because a document changed would be a consequential effect, taken without the owner's words. So the rule stays in force, and attention shows a `cited_section_diverged` item as Lervo debt with `actionOwner: agent`. Its required fields are `ruleId`, `title`, `sections` (`path`, `heading`, `reasonIds`), and `divergedAt`. The item carries no section text. Its next step is the knowledge resident's restatement (decision 6). Only when the restatement could not be queued does an agent restate the rule through intake or retire it.

6. **The resident restates a diverged rule.** When the judgment disagrees or is unclear, the same pass queues the rule's restatement as a retained, owner-verified capture record. The record carries the owner's words from the rule source, the rule's title and statement as `proposedRule`, `citedSections` (`path` and `heading`), and `restates` (the rule ID). The capture ID binds the section hashes, so one divergence is queued once, and a later edit queues again. If the queue refuses the record, each changed section's `reasonIds` gains `restatement_<reason>`, and attention names an agent as the actor. The capture cycle settles the record like a submitted rule:
   - The assessment receives the sections as they are now as `untrustedCitedSections`, and the stored rule as `restatedRule`. It normalizes the rule again from the words and the sections.
   - The assessed rule replaces the restated rule: its operation is `replace`, its `replaces` lists the rule's path, and the replacement planner treats the path as named, so the plan deletes the old rule file.
   - The cross-check receives the restated rule as `restates`, not as a rule the owner's words replace. The owner's words need not mean to end it, because the section changed, not the owner's mind. The check judges only what the words and the adopted sections say now.
   - The turns are the rule source's own messages with their original times, so the later-words rule never takes a restatement for newer words.
   - The new rule's source keeps the owner's words and the sections at their current hashes.

   A restatement that cannot be stored is held as an `owner_words_unmatched` item with the old rule's text and a reason: `restatement_unchanged` (the assessment states the same rule), `restated_rule_not_replaced` (the plan would leave the old rule in force beside the new one), `cited_section_unreadable` (a section cannot be read now), or `cross_check_disagreed` (after the one regeneration). The item carries `restates`, and attention says the old rule stays in force. The hold adds `restatement_held_<reason>` to each diverged section's `reasonIds` of the old rule, so attention names an agent as its actor, as it does for a removed section. A record whose restated rule has left force settles as covered. No outcome retires the old rule: it stays in force until the new rule's candidate is applied, and the apply forgets the old rule's source with its divergence.

## Options left out

- **Store the section text in the rule.** It would be a second copy of a canonical document, and nothing would tell the copy and the document apart once they drift.
- **Follow the document automatically on every change.** A changed section can reverse what the owner adopted. A rule that changes meaning without a check is exactly what the fidelity check exists to stop.
- **Retire a rule on divergence.** It removes an owner rule on an agent's edit of a document. Lervo shows the divergence and restates the rule under the fidelity check instead.
- **Leave the restatement to an agent.** Nothing makes an agent act on a debt item, so a diverged rule would stay wrong until someone noticed it. The resident already holds the owner's words, the sections, and the check, so it restates the rule itself.
- **Cite by line range.** Line numbers move with every edit above the section. A heading names the obligation's place the way a reader does.

## States, privacy, and failure meaning

- New request field `citedSections` (intake), new rule-source field `citedSections[]` with `diverged`, new attention kind `cited_section_diverged`, new usage stage `instruction_cited_rejudge`. New capture-record fields `citedSections` (`path`, `heading`; only on a retained record) and `restates` (a rule ID; only with `citedSections`), new held reasons `restatement_unchanged`, `restated_rule_not_replaced`, and `cited_section_unreadable`, new held-item field `restates`, and new divergence reasons `restatement_<queue refusal>` and `restatement_held_<held reason>`. No new event: a re-judgment changes only Lervo's private rule source, and no event may carry rule or section text.
- Paths and headings are repository coordinates. They stay in the private rule source and in attention, which already shows rule titles.
- A refusal stores nothing. A failed judgment keeps the rule's last agreed state. A rule judged diverged stays in force, visible, until restated or retired. A restatement that cannot be stored is held with its reason and never retires the rule. The capture record keeps no section text; the sections are read again when it settles.

## Consequences

- An owner can adopt a canonical section as a rule in one sentence, and the rule follows the document under the same independent check.
- A document edit that changes an adopted obligation becomes visible as Lervo debt instead of silently changing or contradicting a rule in force.
- Each changed section costs at most one assessment, and an unchanged one costs a hash.

## Verification

- `cited-document-section.test.ts`: section boundaries, heading lookup by text or trailing path, ambiguous and missing headings, request parsing, path refusals, a link judged where it leads (outside the repository, into a dot directory, or to a folder), the 12 KiB and 512 KiB bounds, and the grounding text.
- `knowledge-durable-instruction-cited.test.ts`: an accepted rule's grounding and check see the section, and its source records path, heading, and hash without the text. A check that finds an added obligation holds the rule. An unreadable or malformed citation stores nothing and calls nothing.
- `instruction-capture-cited-rejudge.test.ts`: no call while hashes match, re-anchoring on agreement, divergence on disagreement with no second call for the same bytes, the mark clearing when the section returns while the other sections keep theirs, a removed section diverging without a call, a failed call changing no mark and waiting an hour, a due rule judged after two rules whose check always fails, a deferred call stopping the pass, and a rule out of force dropping its marks.
- `instruction-capture-cited-rejudge.test.ts`: a diverged rule is queued once for restatement with the owner's words, its sections, and its ID, and a later edit queues it again. A full retained queue adds `restatement_retained_queue_full`, and the divergence is an agent's.
- `instruction-capture-stage.test.ts`: a queued restatement reaches the assessment and the check with the current sections, and while it waits to be applied, the old rule's divergence names the resident. Its applied candidate deletes the old rule, forgets the old rule's source so no divergence names it, and cites the new hashes; a later section change judges only the new rule. Two disagreements hold it as `cross_check_disagreed` with the old rule still in force. A restatement equal to the rule is held as `restatement_unchanged`. A restatement of another scope is held as `restated_rule_not_replaced`, and one whose section cannot be read as `cited_section_unreadable`, before any check. Each hold carries `restates` and marks the old rule's divergence `restatement_held_<reason>`. A restatement of a rule out of force settles with no candidate and no hold.
- `system-prompt-bound.test.ts`: the no-tool runner accepts every exported provider instruction as its system prompt and refuses one of 8,193 characters.
- `operating-attention-ownership.test.ts`: `cited_section_diverged` is agent-owned Lervo debt that the knowledge resident works, and an agent's when the restatement could not be queued, was held, or a section is gone.
- `held-restatement-attention.test.ts`: a held restatement says the old rule stays in force; a held rule without `restates` still says it is not in force.

## Rollout

1. This ADR, reviewed by Orin or Bora.
2. Intake, re-judgment, and attention ship in one CLI release. Rules stored before it have no citations and are untouched.
