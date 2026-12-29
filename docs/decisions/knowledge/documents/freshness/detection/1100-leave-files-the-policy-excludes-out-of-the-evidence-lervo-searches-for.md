# ADR-1100: Leave files the policy excludes out of the evidence Lervo searches for

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0463](../../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (which files are replacements and related documents), [ADR-1094](1094-ask-about-a-document-that-mentions-a-removed-path.md) (decision 5: which moved and same-named files are named)
Related: [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md) (which files may be sent)

## Context

A repository's policy lists in `exclude` what is not its knowledge: dependencies, build output, copies of other projects, and any folder its owner adds, such as `private/**`. The scanner never reads those files.

The evidence for a stale document did not ask that list. When a file is gone, Lervo searches Git for where it went: the renamed file, files of the same name, definitions of the symbols the document attached to it, and documents that mention a replacement. For a removed code name it searches for the commits that took it out. Each search kept every file that may not hold secrets. So the provider could be told that `src/plan.ts` is now `private/acme/plan.ts`, with the lines of that file, and could write that path into a document.

## Decision

1. **A file that Lervo found is evidence only when the policy does not exclude it.** This covers replacements, the moved and same-named files of a removed path, the sources whose removed lines are sent, and related documents found by a search. An excluded file takes no place from another one within the bound of a search.
2. **A file that moved to an excluded place is gone.** The evidence says that the path no longer exists and which commit removed it. It does not say where the file went.
3. **A path that the document names itself stays evidence.** The question is about that path, and leaving it out would leave the document without an answer.
4. **Reviewed files below the repository's own `.lervo/` stay evidence.** The policy excludes that folder from the scanner, but ADR-1070 made its reviewed files evidence.

`packages/repository-knowledge/src/document-freshness-evidence-path.ts` owns the rule, `compileFoundFreshnessEvidence`. `packages/repository-knowledge-runtime/src/freshness-replacement-search.ts`, `packages/repository-knowledge-runtime/src/freshness-related-documents.ts`, and `packages/repository-knowledge-runtime/src/freshness-name-removal.ts` ask it for what they find.

## Alternatives rejected

- **Bar excluded files everywhere.** A document that links a file in `vendor/` would rest with `changed_path_not_readable` after each change of that file.
- **Say that the file moved to an excluded place.** That names what the owner left out, and no document should point there.

## Consequences

- On 2026-12-29 the tracked files outside `.lervo/` and `.changes/` that a policy excludes were 1 in this repository and none in `axli` and `argo`. Little changes there. A repository that tracks dependencies or a private folder gains most.

## Limits

- `exclude` is not a guard for secrets. A changed file below a folder that the document names is still sent when the policy excludes it, unless its name marks a possible secret (ADR-1070, decision 12).
- A document that a relation suspicion or `supersededBy` names is not found by a search, so it is not asked.
- A commit's subject is shown as it was written, also when it names an excluded file.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-found-evidence.test.ts`: replacements, related documents, a move to an excluded place, a path the document names itself, and the `.lervo` folder.
- `packages/repository-knowledge-runtime/test/freshness-removed-names.test.ts`: the moved and same-named files of a removed path, and the sources that held a removed name.
