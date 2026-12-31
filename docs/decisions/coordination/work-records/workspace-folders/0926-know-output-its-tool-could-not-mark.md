# ADR-0926: Know output its tool could not mark by tags elsewhere in the repository

Status: `accepted`
Decision date: 2026-12-24
Amended by: [ADR-1122](1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (decision 5: the bound also uses the memory for what a close carried out), [ADR-1153](1153-judge-output-by-the-use-of-each-directory.md) (a pass learns from places in use too)
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (decision 2)
Related: [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md) ([closing](../../../../specifications/knowledge/work-records/closing.md))

## Context

ADR-0888 bounds the output a tool marked. On the owner's Mac on 2026-12-24, most build output had no mark. One Python and Rust repository held 361 `target` directories in its agents' worktrees, 177 GiB by `du`. 7 of them carried a `CACHEDIR.TAG`. The day before, 9 of 347 did.

Cargo tags its output directory only when it makes the directory itself. We reproduced this with an empty crate: when `target/wheels` exists first, Cargo builds into `target` and leaves no tag. In 353 of the 361 directories, `wheels` was the oldest entry. There, the tool that packs the wheel makes the directory before it starts Cargo.

This can happen to any two tools that share a directory. A list of tool or directory names would grow with each pair, and a name does not say who made a directory.

## Decision

1. **Tags cover a path, and the repository remembers what stood there.** When a pass looks at a worktree and finds a directory with a valid cache directory tag, it remembers the directory's path in the worktree, the names of the entries right inside it, and which worktree held each.
2. **A name counts only when the tagged directories of two worktrees held it.** A tag says which tool made the directory, not who made each entry. What someone put by hand stands in one of them; what the tool makes stands in several. A name seen in one worktree, however often, is never taken for output.
3. **An untagged directory counts as output only when such names are all it holds.** All of these must be true:
   - Git ignores it whole.
   - Tags were found at the same path in worktrees of the same repository.
   - Every entry right inside it is a name that counts there.
   - No other repository is inside.

   One other entry may be the only copy, so the whole directory stays then. It is cleared whole or not at all.

4. **The memory lives in the Git directory the repository's worktrees share,** in `lervo-output-marks.json`, so that it goes with the repository. It holds at most 256 paths, and at most 256 entries of each. A memory that does not read counts as empty: less is known to be output, never more.
5. **Only the bound on resting output uses it.** A closing still carries out what has no mark of its own (ADR-0868).

`apps/cli/src/output-mark-memory.ts` owns the memory and the judgment.

## Measured before the change

Read only, on 2026-12-24, over the 424 registered worktrees of that repository:

- 354 worktrees under Lervo's folder had a `target` at their root.
- 2 were tagged. One of them also held two names that are not Cargo's, an unpacked source archive; the other did not.
- The other 352 held only names that stood in both tagged ones, and took 171.5 GiB by `du`.

How much of it rests at a given time, and what the installed product clears, is still to be measured (`pli_6a584c0d17050e160dd8a909`).

## Consequences

- A repository where fewer than two worktrees ever had a tag at that path keeps its untagged output, without a bound.
- A name someone puts by hand into the tagged directories of two worktrees counts too. We do not ask that every tagged directory hold a name: a worktree where only one of the tools ran would then unlearn the output of the others for good.
- A pass learns only from places it looks at. A tag in a place that is in use is learned once that place is looked at, and other places can use it from then on.
- The names right inside a directory are compared, not what is deeper. A file someone put by hand deeper inside a known entry goes with it, as it does in a tagged directory.
- The first pass after this can clear far more than earlier ones. The next build in a cleared place runs again in full.
