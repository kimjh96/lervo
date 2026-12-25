# Applied instruction preparation

Status: `active`
As of: 2026-12-04

This implementation of [ADR-0501](../../../decisions/execution/grounding/0501-share-context-quality-contracts-across-product-surfaces.md) connects exact applied owner-rule preparation to managed context discovery, both terminal providers, and the knowledge-query command. It extends the existing canonical instruction authority; retrieved prose and pending instruction candidates do not become rules.

## Discovery and scope

The existing context filesystem adapter reads root and target-parent `AGENTS.md` files and canonical `docs/instructions/generated/rule_<id>.md` files. Pure scope evaluation uses a bounded `paths` list in YAML front matter. A literal path matches itself and descendants; glob patterns use the existing repository path matcher. Query words, titles, and conversation language do not decide applicability. Files without path scope apply globally unless a [structured context scope](runtime-preparation.md#structured-instruction-applicability) further constrains them. Unsupported or malformed metadata cannot silently become global scope.

Known targets exclude nonmatching scoped rules. Missing or empty targets leave scoped rules unresolved and preserve their complete source and scope metadata for the agent to inspect. This is not proof that future target paths are covered. Global rules remain independently available. Full source bodies preserve conditions and exceptions; the implementation does not infer an exception from free-form text, resolve arbitrary prose conflicts, or override provider-native instruction hierarchy.

Under store authority ([ADR-0687](../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)) the rule folder is gone. The applied-instruction report, the context-quality snapshot, `lervo knowledge query`, and the owner-rule line in attention all read the active rules the Lervo store delivers, the same ones delivery gives. Whether the store holds the rules comes from the store's own record, as for delivery. A checkout behind its base may still carry a policy and rule files from before the move, so its policy is never read when the store exists (`pli_0cde14f6`). Only a host that never created the project's store reads the policy, and asking never creates one. Such a host reports `unavailable` when its policy names the store. A store rule is named `lervo:owner_rule/<rule-id>.md`, never by the removed folder. If the store cannot be read, has never held the repository's rules on this host, or holds a rule that cannot be read, the report is `unavailable` with `instruction_source_unavailable`. It is never `complete` with no rule. The texts an agent reads, the `AGENTS.md` instruction block and the query and remediation hints, name `lervo knowledge rules` there instead of the folder (`pli_adb0cda4`).

Generated-rule discovery admits up to 64 rules and inspects at most 4,096 directory entries. Exceeding either bound fails explicitly; it never selects only the first 16. Each file has a 131,072-byte read ceiling. Safe reads reject symbolic links in every path component, invalid file types, concurrent read changes, empty generated-rule bodies, and invalid UTF-8. Directory identity and membership are checked. This adds no full repository scan, provider turn, or persistent cache.

Managed discovery binds each selected instruction to its full-source hash, including scope metadata. The existing E2 loader rejects changed bytes between discovery and loading. Registered instruction candidates retain the same binding. Existing full-document E1-E3 evidence remains authoritative; this feature does not introduce an event writer or claim provider use.

## Terminal and query delivery

The shared repository-context operation enumerates, reads, packs, and revalidates membership and source bytes before returning owner-rule clauses. It never truncates a clause. Source failure returns an unavailable observation rather than an apparently complete smaller catalog. No new authority or repository mutation is performed.

Since [ADR-0687 delivery](../../knowledge/knowledge-store/delivery.md), compact terminal prompts no longer pack owner rules: the session start, the pre-tool hook, and the prompts of a session without one deliver each rule once per session, and the compact prompt's preparation report says the prompt itself prepared none. Retrieval hooks place complete owner-rule bodies ahead of optional workstream or retrieved-document context. Compact output retains its 4,096-byte envelope and retrieval output its 28 KiB envelope. The existing preamble and bookkeeping contract retain priority; a rule that cannot fit is explicitly omitted. Hooks reserve room for one line, at most 600 bytes, that names every omitted rule by its reviewed title and states that it still applies. A crowded prompt, such as one carrying the synchronous turn-declaration contract, therefore never drops a rule silently. Compact hooks still perform no retrieval or provider query projection. Both providers run the same operation and preserve unmanaged preparation evidence.

`lervo knowledge query <query>` also returns applied owner clauses separately from ranked recommendations. Repeat `--path <repository-relative-target>` to supply up to 64 known targets. The command prepares every applicable owner rule in full, within 512 KiB, which the packer's bound of 64 rules keeps well below, so no rule is left out by a byte budget or in path order ([ADR-0719](../../../decisions/knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md)). Managed-run context prepares rules with the same room. JSON includes `instructions.context` and `instructions.report`; text output labels prepared clauses, unresolved scope, omissions, and unobserved delivery. In an open turn, whose hooks deliver each rule in full, the text gives their count and the command that reads them instead of the clauses; outside a turn it gives every clause ([ADR-0965](../../../decisions/execution/grounding/0965-answer-a-query-with-documents-and-their-best-passages-first.md)). Existing hit ordering, scores, corpus processing, and retrieval limits are unchanged. An empty recommendation list does not suppress global rules.

Retrieval that cannot prepare its recommendations no longer fails the whole query (`pli_3df52ed0`). On a busy host, a full repository scan can pass the 30-second retrieval preparation budget, which ends retrieval with `context_budget_exceeded`. A repository knowledge failure with its own code, such as a knowledge write in progress, ends it the same way. The query then prints, in place of the headline, `Lervo could not prepare repository knowledge recommendations (<code>): <reason>`, followed by the evidence notes and the applied owner instructions, which do not depend on retrieval. It does not prepare context quality, and a requested artifact verification reads `not run` rather than passed or failed. The command exits with 3, and JSON output carries `retrieval: {status: "unavailable", reasonCode, reason}` with no hits and with `quality`, `passages`, and `recording` set to `null`. The rejected preparation stops at its next signal check (`pli_c34ea3f5`), so the command does not keep scanning after it has printed. A completed query carries `retrieval: {status: "completed"}`. The ADE reads no count from output that lacks the headline, so missing recommendations never show as zero. Any other failure, including a context-quality contract violation, is a defect and still fails the command with exit 1.

Example:

```bash
lervo knowledge query "change the API serializer" --path packages/api/src/serializer.ts --json
```

This operation covers applied owner-rule files. It does not claim complete applicability across every configured rule, role requirement, source class, or undeclared future path. Managed instruction discovery additionally retains root and parent instructions through its established path.

## Observation contract

`InstructionPreparationReport` schema 1 is optional as `instructions` inside existing preparation diagnostics. Its scope is exactly `applied_owner_rules`. Required fields are schema version, scope, status, nullable catalog digest, target digest, nullable observed/applicable/excluded/unresolved counts, prepared count, nullable omitted count, prepared byte count, bounded reasons, and `delivery=unobserved`.

`complete` means all admitted clauses in this bounded catalog were prepared with resolved path scope. `incomplete` means scope is unresolved or complete clauses did not fit. `unavailable` means catalog/source inspection failed; unknown denominator fields are null, prepared count and bytes are zero, and no body is returned. None of these states is a full context-quality plan, provider acknowledgement, compliance verdict, or effect permit.

The catalog digest binds source paths, full-source hashes, declared scopes, and applicability; the target digest binds normalized targets or an explicit unknown target set. Raw paths, titles, and bodies remain in the private prepared context, not the diagnostic. The diagnostic contains no query text or source content. Historical reports without this optional field remain readable. No per-turn storage collection is introduced.

| Reason                              | Failure meaning                                               |
| ----------------------------------- | ------------------------------------------------------------- |
| `instruction_scope_unresolved`      | Scoped rules exist but current targets are unknown            |
| `instruction_capacity_insufficient` | One or more complete admitted clauses did not fit             |
| `instruction_source_unavailable`    | Source inspection could not produce usable bytes              |
| `instruction_source_changed`        | Membership or source bytes changed during preparation         |
| `instruction_catalog_overflow`      | The bounded catalog could not enumerate every rule            |
| `instruction_scope_invalid`         | Scope metadata or required rule content could not be resolved |
| `instruction_source_unsafe`         | A source path violates the safe-file contract                 |

## Acceptance and remaining work

Regression cases cover more than 16 rules, catalog overflow, explicit target changes, unresolved targets, full exceptions, capacity exhaustion, malformed metadata, invalid UTF-8, ancestor symlinks, and changed hashes between discovery and E2 loading. Both compact terminal adapters prepare full clauses. Conversation and native-chat fixtures load identical canonical rule bodies through the production context operation. Query fixtures verify that changing targets changes instruction applicability without changing ranked results.

[Runtime preparation](runtime-preparation.md) now supplies local-read/profile bindings, structured descriptors and declared conflicts, relevant exact sections and process-local resource admission. Artifact verification, complete corpus/token observation, real-task quality evaluation, and installed cohorts remain in the [delivery roadmap](../../../roadmap/natural-language-grounding-quality/context-quality-parity.md). Source fixtures establish these narrower behaviors, not full ADR completion or a measured Hit or speed improvement.
