# ADR-0551: Measure the document link web deterministically

Status: `accepted`
Decision date: 2026-11-01
Amends: [ADR-0535](../../../execution/applications/0535-project-core-health-with-actor-owned-attention.md) (broken-links measure)
Amended by: [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md) (missing back-links come from the relation web), [ADR-1069](1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (where the answers are kept, and what a look reads), [ADR-1088](1088-ask-the-turn-that-leaves-a-document-unlinked-to-link-it.md) (who connects an orphan), [ADR-1108](1108-give-the-documents-nothing-links-to-somebody.md) (an unlinked document is a gap)
Related: [ADR-0464](../0464-report-document-drift-and-historical-documents.md) (historical documents and link findings)

## Context

The core outcomes ask for knowledge linked tightly enough that its parts verify and complete each other, and for migrations that break no link. The health projection's broken-links measure was always `unknown`: the lifecycle cache it read records lint validity, not link counts. Lint finds broken links only when it runs, and nothing measured how the documents connect.

The first measurement on 2026-11-01 found these gaps in the Mac checkout of `lervo`, across 1,730 current documents and 4,605 links:

- 17 broken links;
- 104 `Amends:` header links whose target does not link back;
- 152 canonical documents that no other document links to.

## Decision

### One provider-free link web

`buildDocumentLinkWeb` reads the current Markdown and the tracked path set. It reuses the reference extractor and the historical-document marker that lint uses, in a link-only mode so code references never spend the per-document bound. A document that still reaches the bound makes the measure `partial` with `link_extraction_bounded`. It reports:

- **broken links:** Markdown links whose resolved target is not a tracked file or directory;
- **missing back-links:** since [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md), computed from the relation web instead: an amendment in force whose amended document does not name it back;
- **orphans:** canonical documents (by scan priority) inside a directory, other than `README` and `index` files, with no inbound link from another document.

Historical documents are frozen records. They are not checked, need no inbound links, and their links do not count. Markdown under `.lervo/` is a generated projection and is left out.

### Kept in the background, brought to what changed

The answers cover every tracked or untracked, not ignored, Markdown file, and link targets resolve against the full path set. They are rows of the relation web's store, and the health prefetch brings them to the documents that changed since its last look ([ADR-1069](1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md)). [The specification](../../../../specs/repository-knowledge-compilation/relation-web.md#the-answers-kept-with-the-web) says what a look costs.

### Health reports it

The broken-links measure reads those answers. Broken links or missing back-links are a gap; the orphan count is reported with them, because an orphan is unconnected knowledge, not an error. They expire one day after the look that found them. The line names the freshness cycle, which already repairs broken links through reviewed candidates.

## Limits

Repairing missing back-links is not decided here. It edits user-owned documents, so it must go through the reviewed freshness path rather than a direct write. Connecting orphans was open too until [ADR-1088](1088-ask-the-turn-that-leaves-a-document-unlinked-to-link-it.md), which asks the turn that leaves one.

## State, events, privacy, and failure meaning

- The answers are in `.lervo/state/relation-web.sqlite`, private and deletable. Until ADR-1069 they were in `.lervo/state/link-web.json`, which is removed.
- The broken-links value gains optional `missingBacklinkCount` and `orphanCount`.
- No event is added. A look that cannot bring the store to the checkout leaves the measure `unknown` with `relation_web_stale`.

## Verification

- `packages/repository-knowledge/test/document-link-web.test.ts` covers broken links, orphans, the extraction bound, and historical exclusion.
- `packages/repository-knowledge/test/repository-link-web.test.ts` compares each look with one of a checkout that never kept anything, after edits, moves, and removals, and names the documents each look reads.
- `apps/cli/test/repository-health-projection.test.ts` covers the gap rule, the wording, and expiry.
