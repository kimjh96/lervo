# Repository knowledge query

Status: `active`
As of: 2026-10-05

## Scope

This specification owns concepts, claims, relations, impact, lexical ranking, relevance filtering, and reviewed relation projection. The [repository knowledge compilation specification](repository-knowledge-compilation.md) owns source discovery, compilation, and materialization.

## Canonical and projected records

Concept sidecars record title, language, type, path, ownership, lifecycle, source versions, assurance, and freshness. Bundle sidecars record language. Claims cite evidence versions. Relations include `depends_on`, `constrains`, `related_to`, `supersedes`, and `contradicts`.

User-authored Markdown and reviewed semantic sidecars are canonical. Unreviewed structural records, graph projections, and lexical indexes are rebuildable projections.

## Direct retrieval

Impact compares stored and current versions, marking subjects `current`, `stale`, or `unknown`. Query ranks direct concepts using title, path, and body evidence, then applies a deterministic relative relevance floor derived from the strongest current result. The floor prevents isolated weak overlap from loading alongside a substantially stronger task match.

The compatibility exact-term floor uses no language-specific keyword, alias, synonym, or stop-word mapping. Product composition supplies the qualified Lexical v2 implementation through a provider-neutral prepare-once/query-many ranker port. Explicit repository engine selection remains authoritative for secondary knowledge ranking within a managed search turn. Long-running hosts may reuse a prepared index only while the exact repository source revision is unchanged. Indexes are rebuildable, not canonical.

Interactive repository-context preparation, CLI knowledge query, and product search admit the newest 4,096 privacy-valid execution events plus the independently bounded verification corpus. They prove the event chain through the observed head before projecting that window; [ADR-0778](../decisions/execution/verification/execution-evidence/0778-resume-execution-evidence-verification-from-a-recorded-anchor.md) lets them resume after a verified anchor and validate the whole chain again at least once a day. Older events remain canonical in the event store and available to full lifecycle compilation. Execution-history growth alone must not make interactive queries exceed the repository file-count budget.

Interactive preparation shares one verified event traversal between execution and verification sources, captured through the same latest sequence. Combined sources become available only after verification artifacts pass. The SQLite adapter can reuse connection-local validation receipts only after rereading and hashing every raw page and matching its incoming chain hash. This removes repeated computation without reducing history coverage or repository scanning; see [ADR-0497](../decisions/operations/storage/0497-reuse-exact-event-page-verification.md).

Repository preparation compiles exclusion patterns once per scan attempt and overlaps fresh concept-sidecar and publication reads. Every eligible input is processed, results retain registry order, and all existing publication safety and freshness checks remain in force. Read scheduling imposes no new corpus or result limit; see [ADR-0498](../decisions/knowledge/maintenance/0498-prepare-fresh-knowledge-reads-in-order.md).

Query preparation may reuse exact-content-bound source-unit extraction, validated concept decoding, and adapter-owned field analysis across processes. Each preparation still reads current canonical bytes and rebuilds global ranking statistics from the current corpus. Only changed computational inputs are reprocessed; incompatible or corrupt projections fall back to full computation. These projections are optional local state and never write authority. A projection that is not stored, because it exceeds the 128 MiB bound, its directory is unsafe, or the write fails, appears in the result's `unstoredPreparationCaches` with a fixed code, and the CLI text output prints it after the scan coverage line; a repeated entry means every query pays that preparation again. `preparationCache: "disabled"` selects the full reference path; see [ADR-0499](../decisions/knowledge/maintenance/0499-reuse-content-bound-knowledge-preparation-projections.md).

A query no longer rereads a file whose stat stamp (device, inode, mode, size, and nanosecond modification and change times) equals the stamp stored with its earlier reading; every other admitted file is read with the existing safety checks. A reading is stored only outside the two-second racy window, and admission is decided again on every scan. `preparationCache: "disabled"` still reads every file; see [ADR-0829](../decisions/knowledge/maintenance/preparation/0829-reuse-an-unchanged-files-reading-across-query-processes.md).

Preparation caches are stored as keyed shards, and a query stores again only the shards whose entries changed. A reused file reading holds no text; the scan reads the text, checked against the stored hash, only to extract units the unit cache does not hold, to read a skill contract, or to compute the unit of a source the retention budget releases. See [ADR-0831](../decisions/knowledge/maintenance/preparation/0831-store-query-preparation-caches-as-keyed-shards.md).

The Lexical v2 index assembles postings for the terms searches ask for and keeps them for later searches; once assembling term by term would cost more than building every term's postings, it builds them all at once. It builds its fuzzy trigram table on the first search that needs it. A decoded concept sidecar is reused whenever it is plain data, whatever fields it carries. Walking every file, reading every shard and publication, checking every source's units, impact analysis, and hashing every field still follow the size of the repository; see [ADR-0833](../decisions/knowledge/maintenance/preparation/0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md).

Cache envelope schema 2 avoids whole-cache JSON strings, and lexical field reuse shares read-only frequency maps with the index. Old JSON or incompatible binary projections trigger full reconstruction. This changes only the rebuildable representation, preserving source coverage, freshness, scoring, and evidence contracts; see [ADR-0500](../decisions/knowledge/maintenance/0500-avoid-duplicate-knowledge-cache-representations.md).

Ranked results expose the applied `{ id, version }` engine and `adapterBuildId`. This metadata contains no query text, source bytes, credential, provider identity, or personal data. Missing metadata means a compatibility caller omitted the ranker. Invalid, duplicate, unknown, non-positive, or unsafe-score results fail closed. A fuzzy engine hit may have no legacy literal `matchedTerms`; that list reports literal overlap only and does not explain the engine's ranking.

Historical documents, as defined in [ADR-0464](../decisions/knowledge/documents/0464-report-document-drift-and-historical-documents.md), are excluded from default results on both compatibility and ranker paths. The ranker receives a `historical` label and is asked for extra candidates so the result limit still holds. A query naming history as a whole word (`archive`, `archived`, `historical`, `history`, `legacy`, `superseded`, `obsolete`, or `deprecated`) includes those documents; each historical hit carries `historical: true`.

Query results are `recommended`. Ranking and cache evidence do not prove selection, loading, injection, reference, or use.

`lervo knowledge query` prints the command usage only for arguments it refuses. Once the arguments are accepted, a failure is printed as itself, code first, and exits 1; with `--json` it is the command error envelope on stdout. A SQLite store the query uses that another process holds locked ends with `knowledge_query_store_busy`, SQLite's extended result code in the message and in the envelope's `sqliteCode`, and the step to run the same query again. The extended code tells a lock held past the store's wait (5) apart from one SQLite refuses without waiting, such as a read snapshot that cannot become a write (517).

## Reviewed relations (retired)

Knowledge query derives no relation projection, and managed context selects no document from reviewed relations. [ADR-0523](../decisions/search/activation/0523-retire-reviewed-relation-context.md) retired the one-hop projection because it never received a reviewed relation and a comparable linked mechanism showed no quality benefit. Stored `context.selected` events with the `graph_recommendation` reason remain valid; no current path emits that reason. A future relation-based mechanism must enter through the search-engine port and paired comparison under ADR-0302.

## Partial scan coverage

[ADR-0537](../decisions/knowledge/repository/source-intake/0537-degrade-over-budget-scans-by-priority.md) keeps queries available when eligible sources exceed `maxTotalBytes`. [ADR-0544](../decisions/knowledge/repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) hashes every source and budgets only retained text, documents before code and Lervo evidence last. JSON results include `coverage: "complete" | "partial"`, `skippedForBudget: { count, bytes, classes }`, and `retention: { observedOnly: { count, bytes, classes } }`. Coverage is partial only when a document or other knowledge-class source could not be retained. Text output reports the coverage, skipped source count and bytes, and distinct skipped classes on one line. When sources are observed only, a second line reports a Find gap for the actor `repository scanner`: those files are known and change-tracked, but not searched by symbol or section. Hits from retained publications remain recommendations; a partial result never proves repository-wide absence. The publication loader does not reread sources whose text was not retained. Prompt and review context accept this subset; operations certifying currency require complete coverage.

Impact reports and refresh candidates preserve scan coverage and skipped counts, bytes, and classes. An evidence unit absent from a partial scan, or from a scan with observed-only sources, is `unknown` with reason `scan_incomplete`, so it cannot imply deletion or suggest deprecation. A partial report never has overall `current` status. Observed units may still prove their own evidence current or changed. A partial refresh candidate remains `review_required` even when its observed items need no change. These fields add no event or source content; existing relative-path and private-artifact handling applies.
