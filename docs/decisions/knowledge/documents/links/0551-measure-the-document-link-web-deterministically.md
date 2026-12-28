# ADR-0551: Measure the document link web deterministically

Status: `accepted`
Decision date: 2026-11-01
Amends: [ADR-0535](../../../execution/applications/0535-project-core-health-with-actor-owned-attention.md) (broken-links measure)
Amended by: [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md) (missing back-links come from the relation web)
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

### Built in the background, reused until Markdown changes

The health prefetch rebuilds the web only when its input digest changes: the content hash of every tracked or untracked-but-not-ignored Markdown file, plus the full path set that link targets resolve against, and the layout taxonomy that decides canonical and archive scopes. An unchanged digest is re-observed after an hour, so an idle repository's measure does not expire. A look ends at the repository snapshot's revision when that is the one of the last look, and at the file stamps when no document was written since, and otherwise reads only the documents written since their links were kept; [the relation web's store](../../../../specs/repository-knowledge-compilation/relation-web.md#the-links-of-the-link-web) keeps the links and says what a look costs. It writes `.lervo/state/link-web.json` with counts and at most 16 examples of each finding. On the Mac checkout of `lervo` a rebuild takes about 0.2 seconds.

### Health reports it

The broken-links measure reads that summary. Broken links or missing back-links are a gap; the orphan count is reported with them, because an orphan is unconnected knowledge, not an error. The summary expires after one day. The line names the freshness cycle, which already repairs broken links through reviewed candidates.

## Limits

Repairing missing back-links and connecting orphans is not decided here. Both edit user-owned documents, so they must go through the reviewed freshness path rather than a direct write.

## State, events, privacy, and failure meaning

- `.lervo/state/link-web.json`: `schemaVersion: 1`, `observedAt`, `inputDigest`, document, link, and finding counts, and bounded examples with repository paths and line numbers. `governingIndexTooLargeBytes` is there only when the governing index of [ADR-0552](../../../execution/grounding/0552-check-changes-against-the-canon-that-names-them.md) was over its bound; the link counts do not depend on that index and are kept without it. `linksNotKept` is there only when the links of the documents read could not be kept: it gives the reason, the counts are right, and the next look reads those documents again. `lookDigest` is the input digest taken from file stamps instead of text. It is absent when a stamp could not vouch for the text or the links were not kept, and the next look then compares the content hashes. `snapshotDigest` is the digest of the repository snapshot's revision and of the rules' versions. It is there once a look found nothing written since the one before, and it ends the next looks for up to an hour. The file is private, mode `0600`, and deletable. `apps/cli/src/link-web-projection.ts` writes it, never over the bound it reads it with.
- The broken-links value gains optional `missingBacklinkCount` and `orphanCount`.
- No event is added. A failed rebuild leaves the measure `unknown` with `link_web_unavailable`.

## Verification

- `packages/repository-knowledge/test/document-link-web.test.ts` covers broken links, orphans, the extraction bound, and historical exclusion.
- `apps/cli/test/link-web.test.ts` covers generated exclusion, missing back-links, rebuilds on content-only and target-only changes, and re-observation.
- `packages/repository-knowledge/test/document-link-readings.test.ts` compares each look with a reading of everything after edits, moves, and removals. `apps/cli/test/link-web-reading.test.ts` holds a look at the documents that were written, and covers `linksNotKept`.
- `apps/cli/test/repository-health-projection.test.ts` covers the gap rule, the wording, and expiry.
