# ADR-0901: Weigh canon that names only a directory as weak evidence

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) (which documents come first)
Related: [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) decision 8 (nearest level), [ADR-0550](0550-measure-find-on-terminal-turns-and-replay-past-changes.md) (replay)

## Context

[ADR-0556](0556-rank-canonical-documents-that-name-the-task-paths-first.md) puts up to five canonical documents that name a query's target paths before the search results. It counted a document that names the target file and a document that names only a directory above it the same. When no document names the file, the nearest named directory supplies all five places, however broad it is.

In this repository that directory is often `packages`, which holds 39% of the tracked files. Among the 188 `lervo` cases below, `packages` was the nearest named level 93 times, and its documents were among the expected ones 7 times. For `apps/cli` it was 32 times and 0. The decision that governed the work was ranked by the search, then pushed below five documents about something else. ADR-0556 was accepted on recall at 10, where the pushed documents still counted as found, so its replay did not show this. The Find floor in CI ranks without target paths, so it did not either.

## Decision

`packages/repository-knowledge/src/task-canon.ts` owns both the judgment and the order:

- **Named.** A document that names a target itself governs it. Up to five such documents still come first, ordered as ADR-0556 says. A Markdown target governs itself.
- **Nearby.** A document that names only a directory above the target tells where the task is, not what decides it. The same holds for a document that names a target which itself holds other named paths, such as `packages/`. It gets no reserved place. Its nearest level gives it a weight, and that weight joins the search order.
- **Weight.** `1 - ln(held) / ln(all)`, where `all` is the number of distinct paths canon names in the repository and `held` is how many of them the directory holds, itself included. A directory that holds every named path weighs 0. With several targets, the weight is the mean over all of them.
- **Order.** Every document after the named ones is ordered by reciprocal rank fusion: `1 / (60 + rank)` from the search plus `weight / 61` from the canon. 60 is the constant the search engines already fuse with. No value is tuned to a repository, path, or query.

The query command and the replay call the same function, so the replay keeps measuring the order an agent gets. The weight comes from the governing index alone and reads no other file.

## Measurement

Each case was ranked twice by the product code on 2026-12-23, from the same prepared index: once with every naming document first, as before, and once with this decision. Each number is how many expected documents were in the top 5, and in the top 10. One run, on one Mac, over the checkouts as they were that day.

| Repository, cases                           | Expected | Top 5 before | Top 5 after | Top 10 before | Top 10 after |
| ------------------------------------------- | -------- | ------------ | ----------- | ------------- | ------------ |
| `lervo`, 24 reviewed queries                | 60       | 13           | 26          | 32            | 37           |
| `lervo`, 9 queries before a canon edit      | 9        | 3            | 3           | 4             | 5            |
| `lervo`, 60 replayed commits                | 158      | 25           | 54          | 71            | 86           |
| `lervo`, 95 queries whose turn cited an ADR | 235      | 26           | 65          | 81            | 93           |
| `argo`, 60 replayed commits                 | 69       | 30           | 30          | 31            | 31           |
| `flemo`, 26 replayed commits                | 99       | 17           | 14          | 22            | 23           |
| `shiflo`, 60 replayed commits               | 325      | 26           | 27          | 39            | 42           |

`flemo` loses 3 documents in the top 5 and gains 1 in the top 10: its documents name one engine directory, and that directory was usually right. A larger weight would keep them and cost `lervo` more. `axli` had no usable case.

Limits:

- A replay uses a commit subject as the query and today's governing index. A cited ADR is one the turn named later, which is not proof that it governed the work.
- Finding a document is not following it. Whether agents then follow the decision is measured on the installed build (pli_3249b01e).
- A document over the search source bound, or without a stored concept, still cannot be returned. In `argo`, that hides `v8/TRACE.md` from 10 cases. It is a separate cause under the same record.

## Failure meaning

A missing or unreadable governing index still gives only the Markdown documents the targets name, and the search order is otherwise unchanged. No event or stored state changes. As before, a returned document that the search did not rank carries score 1.
