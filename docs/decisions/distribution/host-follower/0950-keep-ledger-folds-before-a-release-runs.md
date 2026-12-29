# ADR-0950: Keep each work ledger fold before a new release runs

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0571](../0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md) (a step before the links switch)
Amended by: [ADR-1104](../../coordination/work-records/kept-folds/1104-name-the-work-ledgers-fold-by-its-rules.md) (the fold kept here serves the terminal hook runtime too, and is reused by releases with the same rules)
Related: [ADR-0830](../../coordination/work-records/0830-keep-each-codes-work-ledger-fold-in-its-own-file.md) (one fold file for each code), [ADR-0873](../../coordination/work-records/0873-look-at-the-work-records-in-parts-so-a-turns-end-waits-for-one.md) (what a turn's end waits for), [ADR-0897](0897-ask-the-previous-cli-before-an-automatic-rollback.md) (another install asked by its own CLI), [host release follower contract](../../../distribution/host-release-follower.md), `pli_8dca1c5b`

## Context

A kept work ledger fold is reused only by the code that made it (ADR-0826, ADR-0830). Every install is new code, so it starts with no fold. `lervo upgrade` keeps one for each repository, but it runs after the links switch. The ADE core restarts on the new release at that switch, so the core itself folded each repository's whole history. It did so inside a look at the work records, on its event loop, and turn ends waited behind it.

Over 28.1 hours on the owner's host (2026-12-23 18:57Z to 2026-12-24 23:03Z), 2 of 579 turn ends took over 10 seconds. One of them, 11.6 seconds, waited behind a look of a core that had just started. Three core starts had a settle step of 10.0 to 31.9 seconds. All three came right after an install, and the fold files of both codes that could still be checked were born at or after the core's start.

On a clone of that store, with 5,656 work records and a host load near 29, the first read without a kept fold took 12.7 seconds in one block. The next two processes, with the fold kept, took 11 and 7 ms. On 2026-12-25, at a load of 30 to 43, the new command took 7.8 to 19.7 seconds in six runs on a clone without a fold, and 0.8 seconds in the one run that found its fold kept.

## Decision

After a release is installed and before its links switch, the host upgrade keeps each registered repository's fold with the new release's own code.

- The running CLI starts `dist/bin.js` of the new install with `host keep-ledger-fold <repository>`, one repository at a time. The fold's identity covers the path and file of the bundle that made it, so the new install must do the work itself. The ADE core and this command run from the same bundle: on the installed 0.105.18, the fold file the core held open carries the identity of that install's `repository-runtime.js`.
- The command is internal. The usage text leaves it out because no person or agent types it.
- It runs with startup effects skipped, and outside every checkout. It opens the store to read only and writes only the fold's own file. Opening the store to write would raise it to the new release's format while the previous release still serves it, and a return to that release would then find a store it cannot read. A store in an older format is folded as it is, and its format changes when the release that runs opens it. A repository without a store gets none.
- All repositories share one limit of five minutes. When it is used up, the release activates without the remaining folds.
- A repository the owner holds is left alone, as in `lervo upgrade`.
- A fold is a rebuildable projection, so no failure here stops the release. `lervo upgrade` still keeps the fold afterwards, and a first read can still build it.

Two other ways were rejected. Naming a fold by a digest of the code's content would keep it across releases that did not change the folding modules, but the bundle holds all of them in one file that changes with almost every release. Folding in pages inside the core would free the event loop, but a turn's end would still wait for the ledger it needs.

## Failure meaning and privacy

The result of an activation, and the follower's cycle result and log line, carry `ledgerFolds`. It is `ran` with one entry for each repository: `kept`, `current`, `no_events`, or `skipped` with a reason.

| Reason                            | Meaning                                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `repository_owner_hold`           | The owner holds the repository.                                                                                                   |
| `work_ledger_fold_time_limit`     | The shared limit ended before this repository's fold was kept.                                                                    |
| `work_ledger_fold_unanswered`     | The new CLI gave no outcome, as a release without the command does.                                                               |
| `work_ledger_fold_failed:<code>`  | The store could not be opened or read, or the hold not checked. A store whose format the new code does not read is one such case. |
| `work_ledger_fold_<other reason>` | The store refused the fold, as `lervo upgrade` reports it.                                                                        |

`ledgerFolds` is `skipped` with `repositories_unreadable` when the registry cannot be read. The text output names only what was not kept. The log gains repository paths, which the follower state already holds. No runtime event is added.

## Consequences

- The running CLI does the activation. The step therefore starts with the upgrade after the one that installs this change.
- An activation takes longer by the folds, about 13 seconds for the largest store measured. The previous release keeps serving in that time.
- Work events written between the fold and the switch are read on from it, so the cost is only those events.
- A release that fails its health check leaves its fold files behind. The fold's own cleanup removes them 24 hours after their last write.
- A rollback restores an older install. Its folds are reused if that cleanup has not removed them; otherwise its first read builds them.
- This removes one cause of late turn ends. The other late end of the day, 17.8 seconds, spent 16.2 seconds finding whether its work had landed. Which Git call took that time is unknown.

## Verification

- `host-upgrade.test.ts`: the folds are kept before a link changes, once, and not again for a release that already runs; a skipped fold is reported and the release still activates.
- `host-ledger-folds.test.ts`: order, holds, the shared limit, each failure, an install that does not answer, and the command in a real store.
- `upgrade-work-ledger-stage.test.ts`: a store in format 3 whose repository has selected format 4 is folded and stays in format 3, while an open to write raises it to 4; a repository without a store gets none.
- `host-follow-cycle.test.ts`: the cycle result carries the report.
- Installed: not measured yet. A day after a release that was activated by this step, the late ends and the longest wait are counted again.
