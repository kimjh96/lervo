# Knowledge query Find: did a turn's query return the canon that governed it

As of: 2026-12-19
Task base: `eb601da4c`
Status: read-only trace on this Mac with installed CLI 0.102.14; reviewer sample judged 2026-12-19; ADR-0852 §8 fix measured on the fixture 2026-12-20, not yet in an installed release

## Scope

This records the Find evidence behind [ADR-0852](../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md). The question is whether each real `lervo knowledge query` of 2026-12-18 and 2026-12-19 returned the canonical document that governed the work that followed. Times are UTC. Code lines are on `origin/main` at `eb601da4c`.

Sources:

- Agent transcripts under `~/.claude/projects/` for every Lervo workspace. Each `lervo knowledge query` Bash call is paired with its tool result and with the turn's later edits and reads.
- Events: `/Users/jonghyeok/Lervo/lervo/.lervo/data/events.sqlite`, `context.selected` with origin `agent_query`.
- Governing index: `/Users/jonghyeok/Lervo/lervo/.lervo/state/governing-index.json` as of 2026-12-19T11:42Z, with 1,436 documents and 1,079 path keys.

Limits:

- Only Claude transcripts carry calls in the window. Codex had 0 calls.
- 2026-12-19 ends at 11:45Z.
- Edits are read from provider edit tools only. Shell writes are not seen.
- 41 calls piped the output through `head`, so their returned list may be cut.
- The replays below run against the corpus of 2026-12-19, not the corpus each query saw.

## Calls and outcomes

| Count | What                                                                                                         |
| ----: | ------------------------------------------------------------------------------------------------------------ |
|   193 | Query calls: 119 on 12-18, 74 on 12-19                                                                       |
|   171 | Direct calls, not inside another script                                                                      |
|   137 | Calls that returned sources: 128 with a readable list (3 of them cut), 9 whose list is not in the transcript |
|    15 | `context_budget_exceeded`                                                                                    |
|    17 | Result not visible in the transcript                                                                         |
|    11 | Not run: `timeout` is not installed on macOS                                                                 |
|     7 | Denied by a hook                                                                                             |
|     4 | Failed                                                                                                       |
|     2 | No sources: knowledge not built                                                                              |

Of the 137 calls that returned sources, 86 match an `agent_query` selection in the store by session and time. For the other 51 the store has no selection, and the cause is unknown. Another 12 calls whose result the transcript does not show do have a selection.

After the query, 113 turns edited files. In 4 turns the agent opened a returned source with the provider's read tool.

## Governing canon from edited paths

The ground truth is an existing canonical document that the turn edited after its query. A document created in the same turn does not count. Of the 128 direct calls that returned sources, 9 qualify. In 6 of the 9, the edited document was among the returned sources.

The 3 misses:

| Query, shortened                                                                   | Governing document                                                                      | Rank without preference, limit 50 |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------: |
| Record installed measurement in ADR-0823 `docs/decisions/knowledge/store/0823-…md` | ADR-0823 itself                                                                         |                                40 |
| scan unit extraction observes the retrieval deadline … `scanner-units.ts`          | `docs/specifications/execution/context-quality/runtime-preparation.md`                  |                           over 50 |
| turn-end reconciliation at Stop … `conversation-turn-reconciliation.ts`            | `docs/specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md` |                                19 |

## Governing canon from an independent reviewer

Bora, an adversarial reviewer, judged a blind sample of 24 of the 92 calls that returned sources and were followed by an edit, drawn with seed 20261219. The reviewer saw the prompt, the query purpose, and the edited paths, never the returned list, and named 1 to 3 governing canonical documents per call, 63 in all. The key that pairs each case with its returned list was kept apart and joined only after the verdicts came back.

| Measure                                               | Result   |
| ----------------------------------------------------- | -------- |
| Governing documents returned                          | 26 of 63 |
| Governing documents on `main` at query time, returned | 26 of 60 |
| Calls with at least one governing document returned   | 17 of 24 |
| Calls with every governing document returned          | 5 of 24  |

Each document's time on `main` is the commit time of the first-parent commit that added it, compared with the query's UTC time as an instant. 3 of the 63 were first committed to `main` after the query: ADR-0837 in call 7, ADR-0840 in call 11, and ADR-0852 in call 24. None of the 3 was returned. A query can read documents of its own branch, so whether they were in the corpus that query read is unknown. They are left out of the second row.

Each of the 37 misses, by where the current ranker puts it today without preference, at limit 50:

| Count | Where it ranks                                      | Cause in code                                                                                                                                      |
| ----: | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
|     3 | First committed after the query                     | Unknown: the corpus that query read is not recorded                                                                                                |
|     8 | Top 20 at the current weight 3                      | The ranker or corpus at query time differed. Today the installed CLI 0.102.14 returns 7 of the 8; the eighth is moved out by preferred conventions |
|    15 | Top 20 only with the phrase branch at weight 1 or 0 | Large documents win the phrase branch (`indexer.ts:188`, `:301`)                                                                                   |
|     3 | Below 50 at weight 3, 21 to 50 at a lower weight    | Large documents win the phrase branch; a lower weight lifts the document, but not into the top 20                                                  |
|     1 | 21 to 50 at every weight                            | The document shares too few terms with the purpose to outrank the large documents                                                                  |
|     7 | Below 50 at every weight                            | The purpose and the document share no distinguishing term, and the document names no path the turn edited                                          |

None of the 37 missed documents names a path its turn edited, so no preference could have reached them. The installed CLI, rerun on the eighth top-20 miss (call 8), puts five preferred conventions first, each with score 1: ADR-0742, ADR-0352, ADR-0716, ADR-0608, and ADR-0725. Six documents over 50 KB follow, and `repository-knowledge-query.md` falls out of the top 20.

Over the 60 documents on `main` at query time, the replay below gives 34 in the top 20 with the phrase branch at weight 3, 45 at weight 1, and 49 at weight 0.

## Causes in code

**Every result is the same large documents.** The 128 calls returned 168 distinct documents out of 2,021. The most frequent were `ade-coordination.md`, in 103 results; `ade-sessions.md`, in 99; `docs/roadmap/ade.md`, in 93; and `delivery.md`, in 91. These are the 3rd to 6th largest documents in the repository, at 104 to 123 KB, while the median document is 3.6 KB. The lexical ranker fuses five branches. The first, `rankLegacy`, has weight 3 (`indexer.ts:301`) and adds `field weight × term count` for each query term (`indexer.ts:188`). It applies no inverse document frequency and no length normalization, and it counts terms such as `the`, `in`, `it`, and `md`. A long document wins that branch for nearly any query.

The 128 queries were replayed through the current ranker with the legacy branch weighted 3, 1, and 0, without preference:

| Legacy weight | Distinct documents in top 20 | Top-20 slots from documents over 40 KB | Most frequent document                              | Governing documents in top 20 (of 9) |
| ------------: | ---------------------------: | -------------------------------------: | --------------------------------------------------- | -----------------------------------: |
|   3 (current) |                          194 |                         1,528 of 2,560 | `ade-coordination.md`, 123 of 128                   |                                    7 |
|             1 |                          310 |                           893 of 2,560 | `ade-coordination.md`, 80 of 128                    |                                    7 |
|             0 |                          652 |                           295 of 2,560 | `scan-budget-priority-implementation.md`, 45 of 128 |                                    7 |

Removing the branch spreads the results across the corpus. On these 9 it returns no more governing documents, but on the reviewer sample it raises the governing documents in the top 20 from 34 to 49 of 60.

**A named document is never preferred.** The query command prefers documents that govern the paths a query names (`knowledge-query-command.ts:163`). The governing index skips every path that ends in `.md` (`document-governing-index.ts:42`), and `governingDocumentsFor` returns only documents that name the path (`document-governing-index.ts:51`). A query that names a canonical document therefore never prefers that document. Of the 11 calls whose purpose named a `docs/…md` path, 5 returned it.

**Top-level directories fill the preferred slots.** `governingDocumentsFor` walks every directory above the named path, up to `apps` and `packages` (`document-governing-index.ts:54`). Five documents name `apps/` and seven name `packages/`. They are conventions such as ADR-0352, ADR-0716, ADR-0608, ADR-0725, and `code-quality-and-commit-ci.md`. Each preferred document is weighted by how many of the named paths it governs (`governing-preference.ts:43-45`), so a convention that names `apps/` governs every named path under it and outweighs a document that names one file. Up to five preferred documents go first, heaviest first (`query-evaluation.ts:100`, `:127`). Of the 128 queries, 116 named an existing path, and for 33 of them every preferred document came only through a top-level directory. In call 8 above, the governing specification ranked 19th on its own. The five preferred conventions moved it out of the top 20.

**The governing specification does not name the code.** Among the 192 code paths edited after a query, 41 are named by a canonical document. For 73 the nearest named key is an intermediate directory. For 55 only a top-level directory is named, and for 23 nothing is. `turns-the-core-starts.md` does not name `conversation-turn-reconciliation.ts`, and `runtime-preparation.md` does not name `scanner-units.ts`.

## Reproduction

The replay imports `queryRepositoryKnowledge` and the product default ranker from the built packages and runs each query purpose through `projectTaskQuery`, with `limit: 50` and the main checkout as root. The legacy weight was changed only in an ignored build copy, which was restored afterwards.

## ADR-0852 §8 fix, measured on the fixture

The reviewer sample and the 9 edited-canon turns are now the test fixture `packages/repository-context/test/fixtures/find-labelled-turns.json`, checked by `find-labelled-turns.test.ts`. The fixture keeps each query purpose and its governing documents: the 60 reviewer documents on `main` at query time and the 9 edited documents. The test ranks each purpose through `projectTaskQuery` and the product default ranker against the checkout's `docs/`, without preference, and fails below 45 of 60 or 6 of 9 in the top 20.

Measured on 2026-12-20 against `origin/main` at `4024c2102`, without preference:

| Corpus and path                                                        | Phrase branch               | Reviewer documents in top 20 | Edited documents in top 20 |
| ---------------------------------------------------------------------- | --------------------------- | ---------------------------: | -------------------------: |
| Main checkout, `RepositoryKnowledgeQueryIndex` with the product ranker | raw counts, weight 3        |                     33 of 60 |                     7 of 9 |
| Same                                                                   | rarity and length, weight 3 |                     47 of 60 |                     7 of 9 |
| Checkout `docs/`, the fixture test's corpus                            | raw counts                  |                     33 of 60 |                     7 of 9 |
| Same                                                                   | rarity and length           |                     47 of 60 |                     7 of 9 |

The 2 documents over the search source bound, `ade-motion.md` and `context-quality-native-sync-implementation.md`, are left out of the fixture corpus. On 2026-12-19 the same replay gave 34 of 60 at weight 3; the corpus changed between the two days.

Query time, both builds over the same 2,015-document index in one process, 4 runs with the build that runs first alternating, 33 queries each, limit 20:

| Measure                          |   Raw counts, per run | Rarity and length, per run |
| -------------------------------- | --------------------: | -------------------------: |
| First query of each purpose, p95 | 659, 714, 490, 613 ms |      604, 582, 669, 645 ms |
| Next 3 rounds, p95               | 402, 452, 443, 260 ms |      385, 461, 454, 334 ms |

The ranges overlap, so no regression is measured at this sample size; a difference under about 200 ms is not resolved. Index construction is not compared: each run builds the second index after the first, which warms it.

The two preference changes are not in these numbers, which are measured without preference. They are covered by `document-governing-index.test.ts` and `governing-preference.test.ts`. The share on installed CLI calls is `unknown` until a release that carries the fix is installed.
