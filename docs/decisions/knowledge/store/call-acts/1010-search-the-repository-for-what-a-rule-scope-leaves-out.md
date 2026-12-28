# ADR-1010: Search the repository for what a rule scope leaves out

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0739](../0739-show-scope-derivation-where-each-areas-work-lives.md) (what the derivation reads, and which derived scopes are decided again), [ADR-0891](0891-doubt-about-a-further-area-leaves-a-rule-its-scope.md) (what the check is told), [ADR-0946](0946-show-scope-derivation-the-test-files-too.md) (stored scopes stay: a path scope decided without the search is derived once more), [rule lifecycle](../../../../specifications/knowledge/knowledge-store/rule-lifecycle.md#deriving-scope) (proposal, check, and scopes decided before the search)
Related: [owner rule scope replay](../../../../evidence/quality/owner-rule-scope-replay.md#what-a-scope-leaves-out-2026-12-27)

## Context

On 2026-12-24 two owner rules were set back to every action by hand, because their derived paths left out work they govern (pli_f3bd4ab4). Derived again on the installed 0.106.4, both scopes still left areas out:

- `rule_60478b8d`, about interface text, left out `packages/repository-knowledge`, where 22 lines write "Lervo could not" failure text, and `packages/repository-knowledge-runtime`, `packages/node-work-admission`, and the diagnostics package.
- `rule_c0f3ce29`, about evidence before claims, left out `packages/core`.

**The cause.** Both sessions see names only: areas, files, and document titles. Nothing in the name `knowledge-convergence-failure.ts` says that it writes text a person reads. The proposal does not have to name an area it leaves out, so the check sees no sign that one is missing, and it agrees. Content that would show the gap is in the repository, and no step looked at it.

## Decision

1. **The proposal says what to look for.** Beside its paths, the proposal lists up to 12 `probes`: literal texts of 4 to 80 characters, on one line, that governed work would contain. A probe is a search text, not a scope, so one outside these limits is left out and the proposal is still judged.
2. **Lervo searches; no session does.** Lervo looks for each probe with `git grep` at the commit of the map, in the tracked files the proposed paths leave out. Markdown files are not searched, because a document that quotes a rule is not work the rule governs.
3. **The check sees where they occur.** For each area with an occurrence, the check gets the area, the probe, the number of lines and files, and up to 4 file names. No file content is sent, so ADR-0739's boundary stands. The check names an area that is really governed through ADR-0891's `missedPaths`, and code applies the same tests to the completed scope as before.
4. **A count never widens a scope.** An occurrence is a question to the check, not an answer. A common word occurs in areas the rule does not govern.
5. **A search that fails is not an empty search.** The proposal is kept, no check runs, nothing is decided, and the failure is reported. A later cycle searches again and runs only the check. A rule whose search failed goes behind every other due rule, so one search that keeps failing never keeps the others waiting. Among the rules whose search failed, the one tried longest ago goes first, so each is tried again. A rule holds at most one proposal, so a rule that needs no search is never kept out by the ones that wait. The search does not depend on the user's Git color settings. `packages/repository-knowledge-runtime/src/knowledge-rule-scope-cycle.ts` decides this order, and `packages/repository-knowledge-runtime/src/knowledge-rule-scope-attempts.ts` keeps the proposals.
6. **A held proposal outlives a commit.** It is kept while the rule's text and both instructions stay the same, and its search and check read the current map. When a path or document it names no longer exists, the rule is proposed again and is not called unsure. The map changes too often to drop a proposal on: 438 of 524 commits on main in the 7 days to 2026-12-26 added or removed a file, and in Nari's replay a rule whose search kept failing was proposed 8 times in 8 cycles.
7. **A failed search never keeps an owner's rule out.** Intake stores the rule and reports its scope as `not_placed` with `search_failed`, or with `repository_unreadable` when Git could not list the repository. The rule applies to every action until the resident derives it. `lervo knowledge rules derive` changes nothing, reports `search_failed`, and exits 1 (`apps/cli/src/knowledge-rule-scope-derive-command.ts`). Neither keeps the proposal, so the resident asks for it once more.
8. **Path scopes decided without the search are due once.** A derived scope of paths that lacks `probeScheme: 2` is due at once (`probe_scheme`), after every other reason except retries. It keeps its scope until the new decision. Scopes of actions, `every_reply`, unsure, and taken-back decisions are not due for this reason: the search looks only for what paths leave out.
9. **Nothing searched is not nothing found.** When a proposal of paths names no usable probe, the check gets `probeHits: null` instead of an empty list. A scope it then agrees with is stored with `leftOutUnsearched: true`, and `lervo knowledge rules show` says that what lies outside the paths is unknown. The rule keeps that scope and is derived again after the 7-day retry wait (`retry_unsearched`).

## Consequences

- On 2026-12-27, 25 of 69 rules in lervo and 28 of 63 in axli had a derived scope of paths. Each takes 2 calls once. A call read about 132,600 input tokens in the trials, so the 53 rules read about 14 million input tokens in all, at the background route and under its existing spacing. No rule with a usable probe is derived twice for this reason. A rule whose proposals keep naming no usable probe takes 2 calls a week until one does.
- A rule whose new decision is `unsure` returns to every action, as with any derivation. That delivers more, never less.
- A search took 1.7 to 6.2 seconds for 9 to 12 probes in this repository. It runs once per proposal, in a child process.
- The search can only find what a probe names. In the trials the diagnostics package stayed out of `rule_60478b8d` in 2 of 2 runs, and `packages/node-work-admission` stayed out of `rule_c0f3ce29` in 2 of 2.
- A file whose content changes later does not make a derived scope due. A new area that starts to do governed work stays out until the scope is derived again for another reason.
- A proposal held by an earlier version names no instructions digest, so it is dropped and asked for once more. How often the installed product paid for a proposal twice before this change is unknown: its usage records do not name the rule.
- Git was seen to end a search with an error in a partial clone that cannot reach its remote. How often that happens on an owner's Mac is unknown.
- The two rules stay on every action until a release with this change derives them (pli_09c45409).

## Rejected alternatives

- **Ask the check to answer for every area.** In 6 trial calls the check listed each area as governed or not. `packages/core` was found in 2 of 2 runs, but `packages/repository-knowledge` was answered "not governed" in 2 of 2. More answers from the same names add no evidence.
- **Widen the scope wherever a probe occurs.** The narrow control rule had occurrences outside its scope in 2 of 2 runs, and the check judged none of them governed work.
- **Send file content.** It is far larger than the names, and it would send repository content that the derivation does not need.
- **Write the two scopes by hand.** That fixes two rules and leaves the other 51 path scopes with the same gap.
