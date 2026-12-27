# Shared runtime context preparation

Status: `implemented`
As of: 2026-10-11

This source implementation covers the owner's remaining-work items 1–5: runtime composition, structured applicability, exact sections, bounded preparation resources, and local task/language projection. These item numbers differ from the earlier delivery-slice table. Artifact verification, new event writers, broad reviewed quality/performance acceptance, and installed rollout remain separate work under [ADR-0501](../../../decisions/execution/grounding/0501-share-context-quality-contracts-across-product-surfaces.md).

## Runtime ownership and bindings

`@lervo/repository-context` composes the existing request/plan validator through `prepareRepositoryQualityContext`. Direct knowledge query, both terminal modes, managed search, and conversation search invoke it. The native-chat fixture uses the same repository composition. The CLI's old managed-search implementation is now a compatibility facade.

The application reads the current project manifest, local knowledge policy, native instruction paths, and generated owner-rule catalog. Its read-scope digest includes canonical local root identity, manifest content and target paths. The policy digest binds policy content and exact instruction versions. Requests bind normalized task content, the observed retrieval generation and build identifier, projected queries, and a versioned resource profile. The core/projector build identifiers identify versioned implementations; they are not installed release attestations. Revalidation rereads policy, catalog membership, rules and selected candidate bytes before returning a plan. Unknown or changed bindings produce bounded failure codes without raw source/error text.

This is authority to prepare current local repository context. It grants no repository write, external effect or provider permission. All delivery/effect capabilities in this read-only composition remain false. Existing managed E1–E3 and consequential-effect gates retain their owners; a preparation plan cannot bypass them.

The returned local result contains the plan or a failure, exact evidence passages, and the owner-rule preparation report. Direct query exposes these in JSON and renders the clauses and passages in text. Terminal context exposes the prepared text; richer plans remain local application results. Managed consumers continue to deliver whole source documents through their existing exact-byte pipeline. Their preparation plans are not replacement delivery receipts.

Corpus completeness and provider token counts remain unobserved in these adapters. Ready/no-evidence cannot be inferred from a nonempty hit list, a bounded candidate list, or an empty result. Native instructions loaded independently by a provider remain missing from this preparation's loaded-clause denominator unless their bodies were prepared here. Accordingly, an ordinary successful local preparation can correctly remain `incomplete`; compact mode with no retrieval remains unavailable for a full evidence plan. The narrower owner-rule report can independently be complete.

## Structured instruction applicability

Canonical instruction frontmatter may add this versioned descriptor alongside existing `paths`:

```yaml
lervo:
  contextScope:
    schemaVersion: 1
    when:
      paths: ["docs/**"]
      artifactKinds: [markdown]
      requestedActions: [repository.write]
    except:
      - artifactKinds: [quotation]
    decision:
      key: publication_language
      value: en
```

`when` conjoins dimensions; values within a dimension are alternatives. `except` is a bounded list of alternative selectors using the same dimensions. A selector can also bind `taskDigests` to exact normalized task content. Missing task/artifact/action coordinates are unknown, not negative evidence. A definite nonmatch excludes the rule; an unknown required coordinate or exception leaves it unresolved. Changing target paths changes task and scope bindings and reruns applicability. Retrieval keywords never supply authority or infer requested actions. Direct query accepts repeated `--path`, `--artifact`, and `--action` flags for these explicit task coordinates, plus `--continuation` for retrieval context; these flags grant no execution permission.

`supersedes` may name exact generated owner-rule IDs at the same authority level. Missing references remain unresolved; cycles among applicable rules conflict. Applicable acyclic replacements exclude their named predecessors. Transitive replacement requires every intermediate rule to be applicable and resolved before exclusions begin. An inactive, unresolved or conflicting intermediate rule cannot suppress another rule. The eligible replacement set is fixed before exclusions, so input ordering does not change a valid chain. The local repository preparation build is version 2, distinguishing this correction from earlier plan bindings. Native instructions cannot use this field to suppress owner rules. Conflicting retained `decision` values for one key preserve both clauses and mark conflict. This resolves declared metadata, not arbitrary contradictions inferred from prose. Unsupported metadata fails closed. Managed discovery refuses unresolved structured conditions or conflicts; unmanaged preparation preserves the complete clauses with explicit limitation diagnostics.

The existing bounds remain: at most 64 rules, 64 paths, 32 action/artifact labels, 16 exception selectors, and 8 KiB frontmatter. Whole rule bodies include their original conditions and exceptions. Packing returns explicit prepared-path identities; source text cannot forge another rule's loaded status by containing a marker string.

## Exact evidence passages

Each recommended document is split into its passages (`packages/context/src/evidence-passages.ts`): every paragraph, list item, table, quotation, and code block, whole, with the headings above it. Fenced code is one block, so a `#` line inside it is no heading. A passage never ends inside a block, and it does not say what the rest of its document adds. Canonical instruction bodies always remain whole.

Each passage carries the full-source hash, byte start/end and its own hash. Strict UTF-8 decoding preserves the BOM and multibyte offsets. Changed source hashes, invalid bytes and oversized sources cannot produce a passage.

The search engine ranks the passages of all recommended documents together, each by its own words under its headings (`packages/repository-context/src/evidence-passage-ranking.ts`), and `packages/repository-context/src/repository-quality-evidence.ts` takes them in that order while they fit ([ADR-0965](../../../decisions/execution/grounding/0965-answer-a-query-with-documents-and-their-best-passages-first.md)). `lervo knowledge query` gives them 20 KiB (`apps/cli/src/knowledge-query-command.ts`), counted as the answer prints them, with the path, the headings, and the line marks (`packages/repository-context/src/evidence-passage-text.ts` owns that form).

The text answer (`apps/cli/src/knowledge-query-output.ts`) prints the count and what the knowledge could not cover, the current documents that name each target file and those that name it without governing it ([ADR-1022](../../../decisions/execution/grounding/1022-name-the-documents-that-govern-a-file-before-it-is-edited.md)), the recommended documents, the passages under one line that says the rest of each document is not shown, then what was not searched, and the owner rules last. Every recommended document either has a passage or is named without one (`pli_51417f79`): `packages/repository-context/src/evidence-omission.ts` owns the reasons. After the passages the answer prints one line per reason, its fixed code first, with the count and up to five paths; `--json` lists all of them in `omittedPassages`, which is `null` when no recommendations were prepared. Naming a document changes neither the selection nor any bound.

| Code                          | Why the document has no exact text                                              |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `evidence_over_budget`        | Its best passage, with its headings, exceeds the bytes left; both sizes given   |
| `evidence_source_too_large`   | The file is over the context source bound; both sizes are given                 |
| `evidence_observation_bound`  | The preparation already holds as many sources or sections as it can             |
| `evidence_instruction_source` | The document is an instruction source of the same query; this claims no loading |
| `evidence_rank_limit`         | None of its passages is among the best for the query                            |
| `evidence_not_ranked`         | One search cannot hold its passages with those of the other documents           |
| `evidence_not_prepared`       | The preparation produced no plan; the `Context quality` line gives its codes    |

Managed full-document delivery remains a complete superset, not a prefix. Legacy terminal receipts understand only full/prefix documents: section-only passages are not misreported as either. Their legacy loading observation stays unobserved; new section receipt writers belong to the separate protocol rollout.

## Resource lifetime

One process-local host admits expensive retrieval stages and exact preparation. It permits two active jobs, at most 32 pending jobs, at most 32 waiters on one semantic job, and a 64 MiB aggregate reservation budget. Each application stage reserves 16 MiB; memory admission can reject before the pending-count ceiling. Reservations account for admission, not a measured process-RSS ceiling. Existing retrieval index/cache owners retain their own allocation and eviction policies.

Exact preparation shares in-flight immutable results only for matching canonical root, normalized task, source generation, candidate hashes, projected queries/builds, plan, capacities and deadline class. Each waiter receives its own attempt identity and detached result. Retrieval whose fresh generation is not yet known uses separate admission rather than reusing a task result; existing exact-generation computational caches continue to own index reuse.

Waiter deadlines include queue time. One cancellation detaches only that waiter. The final waiter aborts underlying work; its slot/reservation remains until non-cooperative work actually settles. A passed deadline counts as the final waiter leaving. Retrieval work receives the host signal (`pli_c34ea3f5`): knowledge query preparation hands it to the repository scan and to the stored concept and publication reads, which start no further file read, and the concept listing no further shard directory, once it aborts; the scan's unit extraction lets due timers run and checks the signal every 32 sources (`pli_1466de3c`), because sources whose text the scan holds or a cache serves wait on no read and would otherwise keep the deadline timer from firing until every source is extracted; checks it after impact analysis, stored concepts, and publication reads and before storing projections; and, once aborted, stores only the file readings and source units its scan finished, without pruning ([ADR-0838](../../../decisions/knowledge/maintenance/preparation/0838-keep-a-stopped-querys-file-readings-and-extractions.md), `pli_1bf84f2f`). Operational search takes the same signal (`pli_2ac95698`): it checks it before each registered document it reads into the corpus, before building the engine's index, and before searching it, and an abort keeps its own reason instead of becoming `engine_selection_unavailable`. Index building and the search call themselves are not interrupted once started. Queue or byte overflow returns `context_budget_exceeded`; cancellation returns `context_cancelled`. A late result cannot become current. Final-reader retirement eagerly evicts the result, so no completed per-task cache or predecessor generation is retained. The host is process-local, not a cross-process machine scheduler.

The local preparation deadline is three seconds; on-demand/managed retrieval admission defaults to thirty seconds, and terminal retrieval uses three seconds. Provider budget is zero. The budget port checks and charges an optional call before execution; these implementations never invoke a provider. This host does not replace budgets for existing separately owned provider query projection.

The terminal knowledge-snapshot cache retains one current identity bound to the exact repository revision, project and policy. Reads require a regular repository file, strict UTF-8 and at most 8 KiB. Persistence checks the cache ancestors, creates a private exclusive temporary file, syncs it and replaces the current file. It removes its temporary file on failure and sweeps recognized regular temporary files from current and previous naming schemes before writing; unrelated entries remain untouched. A racing producer can lose its disposable temporary file without changing the computed result. Unsafe paths, oversized bytes and persistence failures leave the freshly scanned identity available. These rules govern this cache, not every repository snapshot or search cache.

## Task/language projection and evidence

The versioned local projector retains identifiers and target paths and includes bounded continuation context for short requests. It adds no word the caller did not give: a fixed Korean-to-English vocabulary was removed because ADR-0225 and ADR-0319 had already refused such aliases ([ADR-0226](../../../decisions/search/0226-retire-local-hybrid-and-evaluate-bounded-model-fallback.md#amendment-2026-12-23-the-local-projector-translates-nothing)). A request in a language the documents do not use therefore matches only the identifiers, paths and names it shares with them. Publication language does not set conversation language or authority. Output remains at most 500 characters, with a 16 KiB input ceiling and the existing 32-word primary-task bound. No additional provider call or new search engine is introduced.

Managed and direct query paths use the local projection. Conversation search supplies its current workstream objective as retrieval-only continuation. Retrieval-mode terminal search retains its existing validated projector and exact selected retrieval-plan binding; it does not silently substitute the local projector. Compact mode still performs no retrieval or provider projection.

Focused cases cover identifiers, paths, short continuations and that no word is added. These are deterministic implementation checks, not human-reviewed relevance labels or an overall quality-uplift benchmark. No evidence currently justifies replacing the engine or adding a provider reranker in this scope. Broader ablation and real-task acceptance remain in [the evaluation protocol](performance-and-acceptance.md).

## Verification boundary

Focused contracts cover semantic origin parity, stale source rejection, changed task scope, complete exception loading, conflicting rules, late-tail selection, UTF-8 byte integrity, queue pressure, cancellation isolation, provider-call budgets and resource retirement. Existing provider, terminal, managed and conversation regressions remain required. Source verification does not establish installed behavior, artifact compliance, a process-memory peak, or production retrieval/performance improvement.
