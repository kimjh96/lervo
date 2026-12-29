# ADR-1104: Name the work ledger's fold by its rules

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0830](../0830-keep-each-codes-work-ledger-fold-in-its-own-file.md) (what a code's identity is, and that the bundles of one release keep a fold each)
Amends: [ADR-0950](../../../distribution/host-follower/0950-keep-ledger-folds-before-a-release-runs.md) (whose first read the fold kept before an install serves)
Related: [ADR-1017](../../../knowledge/store/ledger/1017-name-the-knowledge-ledger-fold-by-its-rules.md) (the same decision for the knowledge ledger), [ADR-0826](../0826-keep-the-work-ledger-fold-as-rows-read-by-key.md) (the rows), [work records: a kept fold](../../../../specifications/knowledge/work-records.md), `pli_4ea20af8`

## Context

ADR-0830 knew the code that folds by the path, size, inode, and modification time of its bundle. A release therefore has two identities, the CLI's and the terminal hook runtime's, and each install brings two new ones. ADR-0950 keeps a fold before the links switch, but it runs the new CLI, so it keeps the CLI's fold only.

After the install of 0.110.0 on 2026-12-29, the hook runtime's fold file in Lervo's own project was born at 03:00:16Z and last written at 03:00:39Z. Two hooks of one session ran in that time. Its start hook took 15.7 s and its first prompt hook 10.2 s, of which the ledger's stage took 9.8 s. Both passed their limits, and the turn began with 4 owner rules and no work call. After 0.111.0, 1 of 25 prompt hooks was late, 35 s after the install. The fold files were not read that time, so the same cause is likely and not shown.

Each fold of that project is about 40 MB. The folder held 23 fold files and about 0.95 GB on 2026-12-29, because each install leaves two behind for at least 24 hours.

The rules that make a fold change less often than the bundles do. Of the 31 steps between the 32 releases from v0.105.4 to v0.111.1, 5 changed the bundled code of the fold and 1 changed the code that writes and reads its rows.

## Decision

1. A bundle that reads the work ledger is built with a digest of the fold's rules, `__LERVO_WORK_LEDGER_FOLD_RULES__`. `work-ledger-fold-rules.mjs` computes it from the minified code of:
   - `foldWorkLedger` and the empty ledger it starts from;
   - `workLedgerChanges` and `workLedgerOver`, which decide what a keep writes and how a head is read;
   - `foldNextWorkEvents`, the one way from a store's events into the ledger: which types are taken, what of each event reaches the fold, and the place the fold then stands at;
   - `WorkLedgerFoldRows`, with the database form it reaches.
2. The code identity of a work ledger fold is a hash of that digest. The CLI, the terminal hook runtime, and every release with the same rules read and keep one file. Any change in what decision 1 lists gives another file.
3. The step of ADR-0950 stays. When a release changes the rules, the fold it keeps before the links switch now serves the hook runtime's first read too. When a release changes none, the step reads on from the fold already there.
4. Code that runs from its modules' own files, as tests do, has no digest and keeps the identity of ADR-0830.
5. The rest of ADR-0830 stays: code with other rules has a file of its own, unused files are removed after 24 hours, and a process whose file went folds again from the store. A process whose bundle was replaced still keeps no fold.

## Why sharing one file is safe now

ADR-0830 rejected one identity for the two bundles for two reasons.

- _An identity that ignores content would let one release read rows another release's code wrote._ The digest is of that content.
- _A keep of either would still decide what the other reads._ In the reported fault, the hook runtime read no head from rows with another identity, so it had no base and its keep cleared every row. Code with the same identity reads the head that is there. A keep without a base answers `moved` when the newest head is on the store's chain, and clears nothing. A keep with a base adds rows with a later `seq`, which an earlier read never sees, and prunes only rows that no head kept in the last hour needs. Every CLI process of one install has shared a file this way since ADR-0826.

## Rejected alternatives

- **Keep the hook runtime's fold during the install too.** The identity covers the runtime's final path, so the install would have to place the new runtime before the links switch and run it for each repository. Every install would then read each store's whole history twice, although most releases change no rule, and the two files per install would stay.
- **Digest only the fold, with a version raised by hand for the rows' form.** A forgotten version would let a release read rows it does not understand. The form changed once in 31 steps, so including it costs little.
- **A longer limit for the hooks.** The first turn after an install would wait instead of starting without its rules.

- **List the read itself in the digest.** `work-ledger-read.ts` also decides when to keep, when to start again, and which file to open, so most changes to it would cost a read from the start although no row differs.

## Consequences

- The first release with this decision has a new identity, so the step of ADR-0950 reads each store from the start once more. The hook runtime reads on from that fold.
- A change to a module the rules reach counts as a change of the rules, even when no row would differ. The cost is one read from the start, before the links switch.
- Two processes that keep at once wait for each other for at most 2 s, and the later one then answers `busy` or reads on from the other's head. That held between CLI processes before; it now holds between a hook and the core. A keep during ordinary work writes what about 500 events changed.
- How the store decodes an event before the fold reads it is outside the digest, as in ADR-1017. So is the read's own work: which kept head it starts from and when it starts over.

## Verification

All of this was seen in development on 2026-12-29. Nothing was measured on an installed release.

- `work-ledger-fold-rules.test.mjs`: the digest is the same for the same rules and changes with each of ten parts of decision 1, the pick of the events and what is taken of each among them. The read takes events in no other way. The built terminal hook and the split runtime hold the same digest, and no built file is left without a value for it.
- `work-ledger-kept-fold.test.ts`: a hook's first read starts at the head the CLI kept, other rules read from the start and leave the other file, and a read's rows stay while two bundles keep in turn.
- The built CLI ran `host keep-ledger-fold` on a copy of this project's store, about 1 GB, and kept one file of 40 MB. The built terminal hook then answered one prompt on the same copy, twice with that file and twice without any, in turn, with the host's load at about 45:

| Before the hook | Whole run  | Fold files after                              |
| --------------- | ---------- | --------------------------------------------- |
| no fold         | 34 s, 37 s | one, written by the hook under the CLI's name |
| the CLI's fold  | 11 s, 12 s | that one, with nothing written to it          |

All four runs passed the hook's limit of 10 s, because the fresh copy had no prepared knowledge corpus (`corpus_preparation`, 7.9 to 8.9 s in the three runs that recorded it). So these runs show which file the hook reads and what folding costs, not that a first prompt after an install ends in time. That is read from the first install that holds this decision.
