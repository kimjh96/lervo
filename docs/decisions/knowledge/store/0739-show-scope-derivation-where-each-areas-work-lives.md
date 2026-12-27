# ADR-0739: Show scope derivation where each area's work lives

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0729](0729-narrow-owner-rules-to-the-actions-they-govern-and-check-the-conversation-language.md) (what the derivation reads, how sure it must be, and when an unsure decision is derived again), [rule lifecycle](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (inputs, actions, and decisions on the old map)
Amended by: [ADR-0891](call-acts/0891-doubt-about-a-further-area-leaves-a-rule-its-scope.md) (what `high` confidence means, and what the check is told), [ADR-0946](call-acts/0946-show-scope-derivation-the-test-files-too.md) (tests are listed too, on a budget of their own), [ADR-1010](call-acts/1010-search-the-repository-for-what-a-rule-scope-leaves-out.md) (the check also sees where governed text occurs outside the paths, and older path scopes are decided again)
Related: [owner rule scope replay](../../../evidence/quality/owner-rule-scope-replay.md#rules-unsure-for-low-confidence-2026-12-06)

## Context

On 0.88.0, nine owner rules stayed `unsure` for `low_confidence` after scope derivation (pli_5e537fe5). The response contract has no reason field, so each derivation was drawn again with one added field that asked why confidence was not `high`.

- **The cause.** The proposal named each rule's paths from a map with no information about what an area holds. The map gave each workspace package its manifest's `description`, and only 2 of 77 areas had one. A rule about a mechanism, such as the terminal hooks or where the knowledge store lives, could be placed only by guessing packages from directory names. Asked why it was not sure, the proposal said so for 7 of the 9 rules, for example: "The repository map does not show which package holds the hooks or the retrieval-mode fallback, so the CLI, context, adapter and hook-configuration entries are informed guesses." The instruction made it worse. It told the proposal to cover the rest of an area when the governed part cannot be told apart by path, and then to lower confidence when "an entry is a guess". The cover it asked for read as a guess.
- **Two more gaps.** The instruction defined `edit` as any write but never said when a rule governs it. A rule with a clause that constrains a change anywhere, such as "nothing new may depend on a path under ~/orca", got paths it could not bound. A rule about an act with no action of its own, such as waiting on a pull request's checks, got actions the proposal called approximations. The check knew neither the actions' meanings nor the map's files.

## Decision

- **Files in the map.** Each area lists the tracked files it holds itself, relative to its path. Tests, a narrower area's files, and the documents the map lists with their titles are left out. File lists share 120,000 characters. While they do not fit, the area with the longest list names its files one level more coarsely: by the first 3, 2, or 1 dash-separated parts of their names, then by directory, then as the whole area. An entry for several files is a glob such as `src/terminal-rule-*`, and the area is marked `filesGrouped`. Every file of an area matches one of its entries, so no part of an area is hidden. A first version of this change instead kept a sample of a cut area's files. Orin's review of #1290 found that in `apps/cli/` it hid 208 of 456 name groups. A scope narrowed by file names could then pass both the proposal and the check and still miss files neither saw. On `main` at `684a518b3`, the map is about 198,000 characters. 4 of 77 areas hold groups, and every one of 5,986 listed files matches an entry.
- **Grouped entries.** The files inside a group are not shown, so the instruction tells the proposal to cover a group whole, or its directory, and the check to disagree with a glob that names only part of a group the rule's work may fall in.
- **Inputs change more often.** The inputs digest now covers file names, so adding or removing a file changes it. A held proposal is then dropped and proposed again, and a judgment becomes eligible for its retry after 7 days. The 7-day wait still bounds how often a judgment is drawn.
- **Confidence.** Confidence stays a judgment of meaning, and the code still accepts only `high`. An entry follows from the rule when the map shows the work there, or when it is the rest of an area covered whole. A scope is not less certain for being wide. Whether it is too wide or too narrow is the check's judgment (`includes_ungoverned_work`, `misses_governed_work`).
- **Actions.** A rule governs `edit` when a clause constrains a change wherever it is made. A rule narrowed to `edit` arrives at a prompt, a read, or a write, never at the session's start or at the other actions, so a rule that also governs those acts lists them too (Bora's review of #1290). A rule about an act with no action of its own governs the actions that start that act. The proposal and the check read the same map description and action meanings.
- **Re-deriving the unsure rules.** A decision now records `mapScheme: 2`. An unsure decision without it is due at once (`map_scheme`), without the 7-day wait, for the reason ADR-0729 gives for decisions under the old reach: the map changed what the derivation can see, so this is a new judgment. A derived decision stays.

## Rejected alternatives

- **Lower the bar.** Accepting `medium`, or deriving without the confidence fault, would accept guesses. The proposal was unsure because it lacked information, and the map now gives it.
- **Sample a cut area's files.** The first version of this change did so. It hid whole name groups that neither session could see (Orin's review of #1290).

## Consequences

- **Call size.** A derivation call carries about 198,000 characters of map on `main` at `684a518b3`, against about 76,000 before. Calls stay rare: once per rule text, a retry of an unsure judgment no sooner than 7 days, and one re-derivation of each rule left unsure on the old map.
- **Measured.** On the final map, five of the nine rules were derived in both runs. The others stayed unsure in some run, each for a reason the evidence page quotes.

## Verification

- `packages/repository-knowledge-runtime/test/knowledge-rule-scope-map.test.ts`: the map names each area's own files without tests or listed documents. When the lists exceed the budget, the largest area gives way first, and every file still matches one of its area's entries. The derivation tests check that the check reads the same map description and action meanings as the proposal, and that an unsure decision without `mapScheme: 2` is due at once while a derived one stays.
- `packages/repository-knowledge/test/knowledge-delivery-selection.test.ts`: a rule narrowed to `edit` is selected at a prompt, a read, and a write, and at no session start or other action, as the instructions say.
- `apps/cli/test/knowledge-rule-scope.test.ts`: a decision that differs only in its map scheme is stored, an unsure decision on the old map is derived again the same day, and the next cycle is idle.
- [Owner rule scope replay](../../../evidence/quality/owner-rule-scope-replay.md), "Rules unsure for low confidence": the nine rules derived before and after, with each rule's reason from the proposal and the check.
