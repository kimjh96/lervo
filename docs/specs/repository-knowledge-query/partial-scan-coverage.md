# Partial scan coverage of a repository knowledge query

Status: `active`
As of: 2026-12-27

## Scope

This specification owns how a [repository knowledge query](../repository-knowledge-query.md), an impact report, and a refresh candidate answer when a scan could not keep every source. Ranking and results stay with the query specification.

## Coverage and retention

[ADR-0537](../../decisions/knowledge/repository/source-intake/0537-degrade-over-budget-scans-by-priority.md) keeps queries available when eligible sources exceed `maxTotalBytes`. [ADR-0544](../../decisions/knowledge/repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) hashes every source and budgets only retained text, documents before code and Lervo evidence last. JSON results include `coverage: "complete" | "partial"`, `skippedForBudget: { count, bytes, classes }`, and `retention: { observedOnly: { count, bytes, classes } }`. In a query these describe the repository alone, because the evidence window is read apart from the scan. Coverage is partial only when a document or other knowledge-class source could not be retained. Text output reports the coverage, skipped source count and bytes, and distinct skipped classes on one line. When sources are observed only, a second line reports a Find gap for the actor `repository scanner`: those files are known and change-tracked, but not searched by symbol or section. Hits from retained publications remain recommendations; a partial result never proves repository-wide absence. The publication loader does not reread sources whose text was not retained. Prompt and review context accept this subset; operations certifying currency require complete coverage.

Impact reports and refresh candidates preserve scan coverage and skipped counts, bytes, and classes. An evidence unit absent from a partial scan, or from a scan with observed-only sources, is `unknown` with reason `scan_incomplete`, so it cannot imply deletion or suggest deprecation. A partial report never has overall `current` status. Observed units may still prove their own evidence current or changed. A partial refresh candidate remains `review_required` even when its observed items need no change. These fields add no event or source content; existing relative-path and private-artifact handling applies.
