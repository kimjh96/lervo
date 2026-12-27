# ADR-0969: Keep each code's knowledge ledger fold in its own file

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-1017](1017-name-the-knowledge-ledger-fold-by-its-rules.md) (a code is known by its fold rules, so bundles and releases with the same rules share a fold)
Related: [ADR-0830](../../../coordination/work-records/0830-keep-each-codes-work-ledger-fold-in-its-own-file.md) (the same rule for the work ledger), [ADR-0716](../../documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the document check at the commit), [ADR-0855](../0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md) (what a late check records), [the Git hook gate](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#the-git-hook-gate), `pli_a46381fb`

## Context

A new process starts from a fold of the knowledge ledger kept beside the store, so it reads only later events. Every process kept that fold in one file, `ledger/fold.json`, and used it only when its own code had made it.

One release ships several bundles that read the store: the CLI, the Git hook gate, and the terminal hook runtime. A bundle's code identity comes from its file, so each bundle has an identity of its own. A bundle that found another's fold read the whole store from its first event, then replaced the file with its own fold. The next process of another bundle did the same. On the owner's Mac on 2026-12-25, the file was replaced five times in 100 seconds by three identities.

The commit gate paid for this before its document check began. Between 2026-12-24T23:16Z and 2026-12-25T13:49Z, 70 document checks at the commit ended as `deadline_exceeded`, and 67 of them had no time left at their start. About 219 commits were made in that time.

## Decision

1. Each code keeps its fold in `ledger/fold-<code>.json`, where `<code>` is the 64 hexadecimal digits of its identity. No keep replaces the fold another code reads.
2. A process that has just kept its fold removes the folds of other codes that were last written 24 hours or more before it. It treats the old shared `fold.json` in the same way. Any other file in the directory stays. Both times come from the file system.
3. A removal that fails is noted in `ledger-fold-unkept.json` as `unwritable`, like a fold that could not be kept. The fold just kept stays in use.
4. A process whose code has no identity keeps no fold and notes `no_code_identity`.

ADR-0830 also asks whether a connection holds the file before it removes one. That is not needed here: a reader takes the whole file in one read and never returns to it.

## Rejected alternatives

- **A longer bound for the gate or the document check.** The time went into work that had already been done. A longer bound only makes a commit wait for it.
- **One identity for all bundles of a release.** The bundles differ in content. An identity that ignores content would let one code read a fold that other rules made.
- **All folds in one file.** Two processes that keep their folds at the same time would overwrite each other's, unless every keep took a lock.

## Consequences

- The store's directory holds one fold for each bundle in use, plus those of releases replaced in the last 24 hours. A fold of the owner's store is about 5.5 MB.
- A code still in use can lose its fold when it wrote none for 24 hours while another code kept one. It then reads the store once from the start and keeps its fold again.
- After an install, the first process of each new bundle still reads the store from the start.

## Verification

- `lets the bundles of one release fold on from a fold each, whichever kept last` and `removes another code's fold a day after its last write, and only files that are folds`, in `knowledge-store-fold-file.test.ts`. The first fails on the code before this decision.
- Two copies of the CLI build ran the commit gate in turn on a copy of the owner's store, once with this change and once without it. The [measurements](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#the-git-hook-gate) show the time of each.
- Not yet verified: how many document checks still run out of time in an installed release. A day's count after the release answers that (`pli_a46381fb`).
