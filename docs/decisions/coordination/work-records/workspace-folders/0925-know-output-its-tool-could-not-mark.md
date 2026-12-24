# ADR-0925: Know output its tool could not mark by a tag elsewhere in the repository

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (decision 2)
Related: [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md) ([closing](../../../../specifications/knowledge/work-records/closing.md))

## Context

ADR-0888 bounds the output a tool marked. On the owner's Mac on 2026-12-24, most build output had no mark. One Python and Rust repository held 361 `target` directories in its agents' worktrees, 177 GiB by `du`. 7 of them carried a `CACHEDIR.TAG`. The day before, 9 of 347 did.

Cargo tags its output directory only when it makes the directory itself. We reproduced this with an empty crate: when `target/wheels` exists first, Cargo builds into `target` and leaves no tag. In 353 of the 361 directories, `wheels` was the oldest entry. There, the tool that packs the wheel makes the directory before it starts Cargo.

This can happen to any two tools that share a directory. A list of tool or directory names would grow with each pair, and a name does not say who made a directory.

## Decision

1. **A tag covers a path, and the repository remembers what stood there.** When a pass looks at a worktree and finds a directory with a valid cache directory tag, it remembers the directory's path in the worktree and the names of the entries right inside it.
2. **An untagged directory counts as output only when a tag covered all of it.** Git ignores it whole, a tag was found at the same path in a worktree of the same repository, every entry right inside it is one that stood in a tagged directory at that path, and no other repository is inside. One other entry may be the only copy, so the whole directory stays then. It is cleared whole or not at all.
3. **The memory lives in the Git directory the repository's worktrees share,** in `lervo-output-marks.json`, so that it goes with the repository. It holds at most 256 paths, and at most 256 entries of each. A memory that does not read counts as empty: less is known to be output, never more.
4. **Only the bound on resting output uses it.** A closing still carries out what has no mark of its own (ADR-0868).

`apps/cli/src/output-mark-memory.ts` owns the memory and the judgment.

## Measured before the change

Read only, on 2026-12-24, over the 424 registered worktrees of that repository: 354 worktrees under Lervo's folder had a `target` at their root. 2 were tagged. The other 352 held only entries that stood in those 2, and took 171.5 GiB by `du`. How much of it rests at a given time, and what the installed product clears, is still to be measured (`pli_6a584c0d17050e160dd8a909`).

## Consequences

- A repository where no directory at that path was ever tagged keeps its untagged output, without a bound.
- A pass learns only from places it looks at. A tag in a place that is in use is learned once that place is looked at, and other places can use it from then on.
- The names right inside a directory are compared, not what is deeper. A file someone put by hand deeper inside a known entry goes with it, as it does in a tagged directory.
- The first pass after this can clear far more than earlier ones. The next build in a cleared place runs again in full.
