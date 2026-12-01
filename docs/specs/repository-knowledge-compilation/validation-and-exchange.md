# Exchange, Failures, and Acceptance

## Exchange

[ADR-0560](../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed OKF v0.2 export and import. Repository knowledge travels with Git: a clone or another installation can lint and query tracked publications and sidecars without a Hub. Once a repository's knowledge authority is `store` ([ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)), Lervo knowledge no longer travels with Git: its writers write only the host knowledge store ([writers](../../specifications/knowledge/knowledge-store.md#stores-and-writers)), and another host receives it through a store export and import (`lervo knowledge store export`, `import --from <bundle>`). Hub document sharing uses structured shared-context coordinates plus CAS bytes, and capability packages use their separate kind-tagged envelope.

## Failure meaning

| Failure                 | Meaning                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| source unsafe           | Path, symlink, race, or source contract prevents safe reading.     |
| limit exceeded          | File, byte, unit, nesting, response, or navigation bound exceeded. |
| plan stale              | Source, policy, registry, approval, or target changed.             |
| reconciliation conflict | Ownership or identity cannot be resolved automatically.            |
| approval required       | User-byte or conflict operation lacks exact authorization.         |
| apply failed            | Commit failed and pre-event bytes were restored.                   |
| recovery required       | Interrupted or post-commit transaction requires recovery.          |
| lint failed             | Publications, sidecars, manifests, or bridges disagree.            |

## Acceptance

1. Migration, not initialization, gives an undocumented repository English README and AGENTS entrypoints and cited publications.
2. Structural routing precedes exact per-source-approved rewrites from stored candidates.
3. Coverage includes code, configuration, tests, evidence, log metadata, and unsupported files.
4. Large categories shard below both bounds; owned obsolete pages disappear safely.
5. Malicious text cannot trigger tools, network, writes, or provider customization.
6. Codex and Claude pass the same no-capability contract.
7. Semantic changes require reconciliation and human review.
8. Apply and recovery pass failure injection.
9. Lint succeeds and immediate replan has no changed operations.
10. A clean clone reproduces tracked knowledge without a Hub. Under `store` authority, tracked knowledge is the repository's documents and policy; Lervo knowledge stays out of the clone because every writer routes to the store.
11. Invalid or unknown route metadata fails closed; a document or ADR without explicit metadata or recorded semantic classification defers without blocking; application content its package consumes is never a candidate; and leaves respect bounds.
12. Eligible Markdown, including portable skills, enters the language and format lifecycle; immediate replan is current, while changed resources become stale.
13. Fuzzy cross-provider candidates fail closed on weak or ambiguous matches and cannot materialize both pair members.
14. AGENTS bytes remain constant as canonical instructions and skills grow; legacy route projections migrate once and replan current.
15. One-shot durable-rule intake materializes only an explicit, additive, low-risk repository directive with a complete conflict catalog and retains no prompt prose or lexical authority mapping.
16. A fresh provider session retrieves a matching canonical instruction from task-purpose and target-path context while suppressing substantially weaker incidental document matches.
17. A completed result creates a portable-skill candidate only from at least two independently grouped current sources and distinct passed verification runs; its bounded instructions, resources, and execution contracts remain disabled and unmaterialized until exact review and promotion.
