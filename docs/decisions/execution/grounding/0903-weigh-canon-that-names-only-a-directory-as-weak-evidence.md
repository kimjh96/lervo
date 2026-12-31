# ADR-0903: Weigh canon that names only a directory as weak evidence

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) (which documents come first)
Amended by: [ADR-0929](0929-find-every-document-a-query-names-however-long-it-is.md)
Related: [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) decision 8 (nearest level), [ADR-0550](0550-measure-find-on-terminal-turns-and-replay-past-changes.md) (replay)

## Context

[ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) puts up to five canonical documents that name a query's target paths before the search results. It counted a document that names the target file and a document that names only a directory above it the same. When no document names the file, the nearest named directory supplies all five places, however broad it is.

In this repository that directory is often `packages`, which holds 39% of the tracked files. Among the 188 `lervo` cases below, `packages` was the nearest named level 93 times, and its documents were among the expected ones 7 times. For `apps/cli` it was 32 times and 0. The decision that governed the work was ranked by the search, then pushed below five documents about something else. ADR-0556 was accepted on recall at 10, where the pushed documents still counted as found, so its replay did not show this. The Find floor in CI ranks without target paths, so it did not either.

## Decision

`packages/repository-knowledge/src/task-canon.ts` owns both the judgment and the order:

- **Named.** A document that names a target itself governs it. Up to five such documents still come first, ordered as ADR-0556 says. A Markdown target governs itself.
- **Nearby.** A document that names only a directory above the target tells where the task is, not what decides it. The same holds for a document that names a target which itself holds other named paths, such as `packages/`. It gets no reserved place. Its nearest level gives it a weight, and that weight joins the search order.
- **Weight.** `1 - ln(held) / ln(all)`, where `all` is the number of distinct paths canon names in the repository and `held` is how many of them the directory holds, itself included. A directory that holds every named path weighs 0. With several targets, the weight is the mean over all of them.
- **Order.** Every document after the named ones keeps its search rank, less the share its weight takes off: `rank * (1 - weight)`. A document the search did not rank starts right after the last ranked one. So a directory that narrows by a fifth passes at most a fifth of the better matches, and the narrowest one passes them all. The rule has no constant, so nothing in it is tuned to a repository, path, or query.

Reciprocal rank fusion, the first form of this decision, was rejected in review. It is flat: `packages`, at weight 0.20, outweighed about 15 search ranks and moved a document from 7 to 1. The table shows it as "fused".

The query command and the replay call the same function, so the replay keeps measuring the order an agent gets. The weight comes from the governing index alone and reads no other file.

## Measurement

The product code ranked each case on 2026-12-23, from one prepared index per repository. Each number is how many expected documents were in the top 5. "Before" puts every naming document first. "Search only" uses no canon. "Named only" ignores directories. One run, on one Mac, over the checkouts as they were that day.

| Repository, cases                           | Expected | Before | Search only | Named only | Fused | This decision |
| ------------------------------------------- | -------- | ------ | ----------- | ---------- | ----- | ------------- |
| `lervo`, 24 reviewed queries                | 60       | 13     | 26          | 27         | 26    | 27            |
| `lervo`, 9 queries before a canon edit      | 9        | 3      | 2           | 3          | 3     | 3             |
| `lervo`, 60 replayed commits                | 158      | 25     | 63          | 59         | 54    | 59            |
| `lervo`, 95 queries whose turn cited an ADR | 236      | 26     | 68          | 67         | 65    | 67            |
| `argo`, 60 replayed commits                 | 69       | 30     | 16          | 23         | 30    | 26            |
| `flemo`, 26 replayed commits                | 99       | 17     | 10          | 10         | 14    | 12            |
| `shiflo`, 60 replayed commits               | 325      | 26     | 28          | 27         | 27    | 27            |

In the top 10, in the same row order, this decision finds 38, 5, 89, 94, 31, 22, and 42. Before, it was 32, 4, 71, 81, 31, 22, and 39.

Over the 60 replayed `lervo` commits, 3 documents entered the top 5 only through a directory, and none was expected. With fusion it was 33 documents, and 1 was expected.

What it costs:

- `argo` loses 4 documents in the top 5 and `flemo` loses 5, and neither loses any in the top 10. Their documents often name one directory that is usually right. A larger weight would keep them and cost `lervo` more.
- On the replayed `lervo` commits, search alone finds 4 more than this decision. Those are lost to the places reserved for documents that name a target, which ADR-0556 decided and this decision keeps.

`axli` had no usable case.

Limits:

- A replay uses a commit subject as the query and today's governing index. A cited ADR is one the turn named later, which is not proof that it governed the work.
- Finding a document is not following it. Whether agents then follow the decision is measured on the installed build (pli_3249b01e).
- A document over the search source bound, or without a stored concept, still cannot be returned. In `argo`, that hides `v8/TRACE.md` from 10 cases. It is a separate cause under the same record.

## Failure meaning

A missing or unreadable governing index still gives only the Markdown documents the targets name, and the search order is otherwise unchanged. No event or stored state changes. As before, a returned document that the search did not rank carries score 1.
