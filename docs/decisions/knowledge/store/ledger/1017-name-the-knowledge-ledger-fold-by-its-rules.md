# ADR-1017: Name the knowledge ledger's fold by its rules

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0969](0969-keep-each-codes-knowledge-ledger-fold-in-its-own-file.md) (what a code's identity is, and that every new bundle reads the store from the start)
Amended by: [ADR-1104](../../../coordination/work-records/kept-folds/1104-name-the-work-ledgers-fold-by-its-rules.md)
Related: [ADR-0950](../../../distribution/host-follower/0950-keep-ledger-folds-before-a-release-runs.md) (the work ledger's fold at an upgrade), [ADR-0830](../../../coordination/work-records/0830-keep-each-codes-work-ledger-fold-in-its-own-file.md) (one work ledger fold per code), [ADR-0716](../../documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (the document check at the commit), [the Git hook gate](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#the-git-hook-gate), `pli_2df5fc7e`

## Context

ADR-0969 gave each code its own fold of the knowledge ledger. A code was known by the path, size, inode, and modification time of the bundle file it ran from. So every install gave the CLI, the Git hook gate, and the terminal hook runtime three new identities, and the first process of each read the store from its first event, about 10,000 events in Lervo's own project.

The commit gate has 1.5 seconds for everything. On a copy of the owner's store, a gate that had to read the store from the start reached its document check after a median of 1,268 ms at a load average of 23 on 10 cores. With a kept fold it took 192 ms at 22 to 26. In Lervo's own project on 2026-12-26, each of 5 installs was followed by one gate that read the store from the start, and 2 of those 5 ran out of time. Of the 522 gates that folded on from a kept fold, 11 did.

The rules that make a fold rarely change. The bundled code of the two modules that hold them, with all they import, was the same from v0.98.0 to v0.106.4, and one other version covered v0.93.0 up to v0.98.0. Of 63 release tags, 60 were built for this comparison; 3 did not build with the comparison script and are unknown.

## Decision

1. A bundle that reads the knowledge ledger is built with a digest of the fold's rules: the minified code of `knowledge-store-fold.ts` and `knowledge-store-ledger.ts` with every module they import. The first holds how an event changes the fold, the second which events are read. `knowledge-ledger-fold-rules.mjs` computes it for every bundle.
2. The code identity of a knowledge ledger fold is a hash of that digest and the fold file's form version. Bundles and releases with the same rules share one fold file. Any change in the rules, or in the file's form, gives another file.
3. Code that runs from its modules' own files, as tests do, has no digest and keeps the identity of ADR-0969.
4. Whether an install has replaced a running process's code is still read from its files. A replaced process keeps no fold.
5. The proof at use does not change: a process compares the hash of the fold's last event with the store before it folds on.

## Rejected alternatives

- **Keep the fold during the upgrade, as ADR-0950 does for the work ledger.** It moves the read to the upgrade for each of three bundles and in each project, and repeats it at every release although the rules did not change.
- **A digest of the whole bundle.** ADR-0950 found that it changes with almost every release. That holds for the bundle, not for the two modules this digest covers.
- **A version number raised by hand.** A change to the rules without a new number would let one code read a fold that other rules made. ADR-0969 rejected an identity that ignores content for the same reason.
- **A longer bound for the gate.** Every commit would wait for work that was already done.

## Consequences

- The first release with this decision still reads the store from the start once for each project, because the identity is new. So does a later release that changes the rules.
- A change to a module that the rules import counts as a change of the rules even when no fold would differ. The cost is one read from the start.
- The code that decodes an event before the fold is outside the digest. An event's payload is read as it was stored, and a change in the fold file's own form must raise its version, as before.
- Two bundles may write the same file at the same time. Each write replaces the whole file, and either fold is a correct one.
- The work ledger's fold keeps its identity by file. ADR-0950 already keeps it before an upgrade switches the CLI.

## Verification

- `folds on from the fold another bundle or release kept when its fold rules are the same` and `folds from the start when a release changes the fold rules, and leaves the other fold`, in `knowledge-store-fold-file.test.ts`; `knowledge-ledger-fold-rules.test.mjs` for the digest and every built bundle; and `knowledge-gate-bundle.test.ts`, where a second install of the built gate folds on over a ledger whose first event no longer reads. With the identity put back to the bundle's file, 4 of these tests fail.
- The first gate after an install, with and without this decision in turn, on a copy of the owner's store: 22 of 22 read the store from the start before and 0 of 22 after. The [measurements](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#the-git-hook-gate) show the time of each.
- Not yet verified: the effect in an installed release. A day's count after a release that follows another one with the same rules answers that (`pli_2df5fc7e`).
- Not removed by this decision: 11 of the 13 late gates counted above had a kept fold. Why they were late is still being measured (`pli_2df5fc7e`).
