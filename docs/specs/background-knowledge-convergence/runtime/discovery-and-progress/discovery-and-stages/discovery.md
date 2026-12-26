# Discovery

Startup, canonical event changes, repository edits observed by the Node resident, and an adaptive reconciliation timer discover existing debt and the last ordinary source edit.

Wakeups use a 30-second quiet window with a 60-second maximum delay. A bounded one-second event-head check supplements filesystem notifications. While idle, the timer backs off from 60 seconds to a 15-minute ceiling. An unchanged [change fence](../resident-cycle.md) skips the full cycle, except that the ceiling cycle always runs in full.

Only one repository cycle runs at a time. A pending wakeup survives an active cycle.

A file or `HEAD` change during the complete capture is `source_bytes_changed`, not an unsafe source; the scanner names the repository-relative path. Discovery retries such a capture up to three times before the cycle fails, so a commit during discovery does not abort subsequent stages ([ADR-0465](../../../../../decisions/knowledge/documents/0465-commit-settled-knowledge-documents-at-batch-boundaries.md)). The scanner itself also scans again, at most three times, when it sees such a change ([ADR-0484](../../../../../decisions/operations/services/0484-keep-upgrades-exclusive-with-background-knowledge-work.md)).

The seven stages are `assessment`, `canonical_review`, `canonical_integration`, `normalization_generation`, `normalization_review`, `normalization_apply`, and `lifecycle_verification`. One obligation repeats the first six: after every settled canonical workset normalization has one turn, and then assessment goes on while sources remain. After the last assessment, normalization runs until no document is left for it, and `lifecycle_verification` follows ([ADR-0958](../../../../../decisions/knowledge/semantics/normalization/0958-take-turns-between-canonical-assessment-and-normalization.md)).

An obligation belongs to one snapshot, policy, debt, and delegation. When the repository returns to bytes whose obligation was superseded, discovery opens another one for them. It stops with `knowledge_effect_undone_repeatedly` instead when Lervo's own commits at those bytes were already undone more than three times, counted across all of their obligations ([ADR-0902](../../../../../decisions/knowledge/maintenance/admission/0902-open-another-obligation-when-a-repository-returns-to-superseded-bytes.md)).
