# ADR-1052: Read a change above GitHub's file limit from both trees

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0786](../continuous-integration/0786-verify-open-pull-requests-again-when-main-changes-what-they-touch.md), decision 1 (`changes_unknown` and `files_unknown`)
Related: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), `pli_104614901e9d8b0c2a5cd1bd`

## Context

ADR-0786 selects pull requests by the paths GitHub's compare lists. The compare lists at most 300 files, so a list that long counted as unknown.

- **A large pull request was held by every push.** #2692 changes 371 paths. It passed at 21:41:39Z on 2026-12-27 and was held at 21:43:26Z for the merge of #2707, with "What this pull request changes could not be read". That push did share two documents with it, but the hold could not say so.
- **A large push would hold every pull request.** A landing joins up to ten pull requests in one push to `main` (ADR-1047), which can exceed 300 files. None had by this date.

A pull request's own file list has pages, but it starts at the base GitHub recorded, so it also names `main`'s changes (ADR-0786, decision 1).

## Decision

1. **A compare that lists 300 files is read from the trees.** `lib/ci-compared-paths.mjs` reads the whole trees of the merge base and the head, and takes every path whose content or mode differs or that only one of them has. This holds for a pull request and for a push to `main`. A shorter list is taken as it is. A cut-off list costs two more calls.
2. **What cannot be read still holds.** A tree GitHub cuts off, a compare without files or a merge base, and a call that fails leave the paths unknown. An unknown pull request is held for `files_unknown`, and an unknown push holds every pull request for `changes_unknown`. The job logs the cause under its own code: `compare_files_missing`, `compare_merge_base_missing`, `git_tree_incomplete`, or `push_not_ahead`.

## Consequences

- **A large pull request is held for what `main` touches.** With #2692's paths as they were on 2026-12-28, 13 of the 79 pushes to `main` in the day before reach none of them and would no longer hold it. 44 share a path, 6 both change the ADE, and 16 change a shared input, so a large pull request is still held often.
- **The tree has a limit too.** GitHub [documents](https://docs.github.com/en/rest/git/trees) at most 100,000 entries and 7 MB for a recursive tree. This repository's tree had 11,993 entries and 3.2 MB. Past the limit, large changes count as unknown again, and the log says so.

## Verification

- On #2692, the paths from the trees equal the 371 that `git diff --no-renames` gives from the same merge base.
- `scripts/quality/test/ci-compared-paths.test.mjs` covers the limit, an added, removed, edited, renamed, and mode-only path, and each cause. `scripts/quality/test/ci-main-moved.test.mjs` runs `hold` for a large pull request and a large push, each untouched, sharing a path only the trees show, and cut off.
