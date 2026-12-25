# ADR-0929: Find every document a query names, however long the query is

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) (which documents come first)
Related: [ADR-0903](0903-weigh-canon-that-names-only-a-directory-as-weak-evidence.md) (the order after them), [ADR-0906](../../knowledge/maintenance/preparation/0906-search-every-current-document.md) (what the query searches)

## Context

`lervo knowledge query` cuts its text to 32 words, 32 search terms, and 320 characters before it searches. It said nothing about what it left out. An agent that wrote a document's file name late in a long query got an answer without that document, and could not tell a missing document from an unsearched word.

A path in the text already counts as a target path under ADR-0556. A bare file name, such as `migration.md`, did not: it was only a search word, so the cut could remove it.

## Decision

- **Named documents come from the whole request.** The query evaluation knows every document it holds, so it resolves the names there, from the text as written plus the `--path` values. `packages/repository-knowledge/src/named-documents.ts` owns the resolution. A name is a whole path, or the end of exactly one path.
- **They come first.** Every document the request names comes first, in the order the request names them. Documents that govern a target path fill the rest of the first five places. `packages/repository-knowledge/src/task-canon.ts` owns this order.
- **A shared name decides nothing.** When several documents end with the same name, none is chosen. The name stays a search word.
- **Withheld documents stay withheld.** A historical document is returned only under the rules that already apply to it.
- **The cut is reported.** The search bounds do not change. The answer names the words it did not search under the code `query_over_search_bound`: how many, and the first ten.

Raising the bounds was rejected. It would only move the point where a name disappears, and it would change the results of queries that lose nothing today.

## Measurement

The same prepared index ranked each query with and without this decision on 2026-12-24. The queries are the distinct ones agents ran, read from the provider transcripts on one Mac. Queries that hold `$` or a backtick were left out, because the shell may have changed them. This is a later set than the 958 queries in which the defect was found.

| Repository | Queries | Words left out | Name a document | Missing a named document, before | After | Queries that name none | Of those, changed |
| ---------- | ------- | -------------- | --------------- | -------------------------------- | ----- | ---------------------- | ----------------- |
| `lervo`    | 789     | 149            | 165             | 3                                | 0     | 624                    | 0                 |
| `axli`     | 725     | 70             | 86              | 0                                | 0     | 639                    | 0                 |
| `argo`     | 98      | 2              | 64              | 0                                | 0     | 34                     | 0                 |

In `lervo`, 42 queries named a document in a word that was left out. The search still found the document in 39 of them through other words; the other 3 are the ones missing before. 21 queries had a named document outside the top 5 before, and 1 has now: it names more than five documents. In 21 queries the named document displaced others from the top 5, 24 documents in all.

Limits:

- The displaced documents were not judged for relevance.
- 2 names in the `lervo` queries belong to several documents, so they decide nothing.
- A request that names more documents than the answer has places still loses the last ones.
- The counts come from the product code in a test run, not from the installed command.

## Failure meaning

`query_over_search_bound` is a notice, not a failure: the results are valid for the words that were searched. It is printed only in the command's own answer. No event or stored state changes.
