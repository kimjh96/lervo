# Dispatch and local inspection

## Historical scope and command removal

The descriptions under Routing, Local inspection, and Other errors below are retained historical wrapper descriptions. Their present-tense wording describes that historical surface, not verified current command availability. The executable sources were not supplied for this reassessment.

[ADR-0529](../../decisions/knowledge/semantics/0529-remove-the-semantic-compilation-pipeline.md), accepted on 2026-10-24, removes `compile`, `compare`, `stability`, `merge-candidate`, `fuzzy-merge-candidate`, `reconcile`, `review-policy`, and `review`, plus `materialize <review-id>`. Consequently, the compilation routing, review forwarding, and Reconcile subsection below must not be used as current command instructions. The decision retains `materialize --recover` for interrupted knowledge materialization. It does not independently verify the remaining wrapper descriptions.

## Routing

The dispatcher removes the leading subcommand when forwarding convergence, worker, canonicalization, normalization, review-policy, review, materialization, structure, freshness, and instruction commands.

Refresh invokes migration in `refresh` mode. Compile, compare, stability, merge-candidate, and fuzzy-merge-candidate share the compilation wrapper. Pattern effect takes precedence over general pattern dispatch and receives the supplied services. Instruction receives the optional `groundProductionRequest` service only when supplied.

Routing does not establish imported handler behavior or successful execution.

## Local inspection

Reconcile, lint, and query parse options strictly, accept `--json`, and resolve `--root` relative to the CLI working directory, defaulting to `.`. Lint rejects positional arguments. Reconcile requires exactly one compilation ID. Query joins and trims positional words and rejects an empty sentence. [ADR-0560](../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed the impact and refresh-candidate wrappers; impact analysis still feeds lint and query.

### Reconcile

Reconcile collects local supplemental sources and builds a reconciliation plan. Text output counts registration, generation, relation, user-patch, conflict, and review-required dispositions and describes the plan as read-only. Conflict status returns one; other successfully returned statuses return zero. This wrapper has no apply operation.

### Lint

Lint collects local supplemental sources only when a claim or a relation cites a unit that the repository does not hold ([ADR-1177](../../decisions/knowledge/maintenance/preparation/following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md)). It prints JSON or validity, concept count, error and warning counts, and issue details. Outside a knowledge transaction it keeps its readings in local preparation caches for the next lint and query, and names each cache it could not store; the lint of `lervo upgrade` keeps none ([ADR-1058](../../decisions/knowledge/maintenance/preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md)). It also brings the stored relation web to the checkout ([ADR-1081](../../decisions/knowledge/maintenance/preparation/1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md)). It returns zero only when `result.valid` is truthy. Once JSON mode is parsed, caught errors use `writeCommandError`; otherwise it prints the code and message, and the usage text only after a wrong command line.

### Query

Query uses interactive local supplemental sources and `productDefaultRepositoryKnowledgeRanker`. Text output includes hit count, scores, titles, paths, and freshness, explicitly distinguishing recommendations from evidence of loaded, injected, or used context. Successful queries return zero, including queries with no hits.

## Other errors

Other locally handled exceptions leave through `writeCommandError` and return one: the fixed code first, then the message, and the usage text only after a wrong command line ([ADR-1032](../../decisions/operations/diagnostics/1032-print-a-failures-code-first-and-the-usage-only-for-a-wrong-command-line.md)). Unsupported subcommands are a wrong command line. The output is not redacted.
