# ADR-1139: Rebuild a checkout's generated knowledge where its health is refreshed

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0923](../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (the rebuild runs first in its slot), [the Lervo knowledge store](../../../../specifications/knowledge/knowledge-store.md) (background work writes one thing in a checkout)
Related: [ADR-0933](../../../operations/storage/0933-keep-no-copy-of-a-refresh-that-lervo-can-rebuild.md), [ADR-0934](0934-plan-structural-knowledge-from-the-repository-alone.md), [ADR-0937](0937-build-knowledge-on-its-own-only-over-bytes-lervo-knows.md), [ADR-1110](../cycle-observation/1110-refresh-repository-health-in-a-process-of-its-own.md), [ADR-1126](../cycle-observation/1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md), pli_258bfe50a6f865b9c7047b6a

## Context

A checkout holds generated knowledge that Git ignores: the bundle under `.lervo/state/knowledge/current/` and the pages under the publication root. Health reports `materialization_stale` when it no longer matches the repository's files.

On 2026-12-30 `axli` had reported that since 2026-11-28 with 26 files behind, and `argo` since 2026-11-29 with 14.

Cause: since knowledge moved to the Lervo store, background upkeep writes its results in a view of its own and never in the checkout. Only the knowledge stage of `lervo upgrade` still rebuilt the checkout's bundle. That stage takes one plan at a time and stops at a document layout plan that waits for a review, as both repositories have. Where it does run, the next commit of a document makes the bundle stale again until the next upgrade.

The plan for the bundle does not depend on the layout plan. It was `ready` in both, with no blocker.

## Decision

1. **The resident rebuilds the bundle in the checkout.** The process that refreshes a repository's health looks at the bundle after it (`refreshCheckoutBundle` in `apps/cli/src/checkout-bundle-refresh.ts`). When the plan is ready and changes something, it applies it as `lervo knowledge refresh --apply` does, through one function they share, `apps/cli/src/structural-materialization.ts`. It calls no model and leaves nothing to commit.
2. **Only files that are Lervo's own and that Git ignores.** `leavesOnlyRebuildableFiles` in `apps/cli/src/generated-effect.ts` holds the rule, and ADR-0933 uses the same one to keep no copy. One tracked file, or one page that a person edited, holds the whole rebuild.
3. **At most once an hour, and only after a change.** A checkout is looked at again when its revision moved since the last look and an hour passed. After a failure, and while the owner holds the repository, it is looked at every hour without a change. A new process looks once.
4. **In the slot of ADR-0923, before the lifecycle recording.** `apps/cli/src/resident-projection-prefetch.ts` holds the hour and the order. One checkout at a time, and the lifecycle recorded next describes the rebuilt bundle.
5. **The resident's log says what happened** in one line (`apps/cli/src/checkout-bundle-line.ts`): how many files were rebuilt, why the bundle was left, or the code of the failure. A current bundle gets no line. After that, a second line names the folders that killed writes left and that may hold a person's text (`leftByKilledWrites`), also when the bundle is current. It comes back at each look until the folder is gone, so in a checkout whose revision stays, once for each new process. A folder that CLI 0.111.7 or earlier left, `apply-<random>`, gets no line.

### Failure meaning

| Result        | Code                              | Meaning                                                                    |
| ------------- | --------------------------------- | -------------------------------------------------------------------------- |
| `held`        | `repository_owner_hold`           | The owner holds the repository. Tried every hour.                          |
| `held`        | `knowledge_plan_blocked`          | The plan has blockers. `lervo knowledge refresh` names them.               |
| `held`        | `checkout_bundle_not_rebuildable` | A changed file is tracked by Git or was edited. The same command names it. |
| `failed`      | the code of the error             | Nothing changed, or what was written was put back. Tried after an hour.    |
| `left`        | `checkout_bundle_write_left`      | A killed write's folder may hold a person's text. The line names its path. |
| `left_unread` | the code of the error             | The folders of killed writes could not be read. Looked at after an hour.   |

While it is held or failed, health keeps saying `materialization_stale`.

### A write that is killed

The resident ends this process with `SIGKILL` when it stops or is upgraded (`apps/cli/src/resident-projection-process.ts`), so a write can end between two files. Each file is swapped whole, so some are new and some old. The generation manifest is one of them. After such a kill it can be missing, or name other bytes than a page holds, and a plan that trusted it alone took Lervo's own page for a person's edit and held the bundle for good.

So every structural write first records, in its own folder, which bytes it reads and writes are Lervo's. A plan trusts that record as it trusts a manifest, and the next look ends the work. A page that a person edited is in neither. The next write that succeeds deletes the folders of writes whose process ended, unless one holds other bytes. [Bounded publication lifecycle](../../../../specs/repository-knowledge-compilation/structural-publication/compilation-and-publication/publication-lifecycle.md#a-write-that-was-killed) has the details.

## Rejected alternatives

- **Let the upgrade go past a waiting layout plan.** The bundle would be current on the day of an upgrade and stale after the next commit.
- **Rebuild it from the upkeep cycle.** The cycle works in the view, and its steps wait for one another. This work belongs to the checkout and needs neither.
- **Stop reporting it.** `lervo knowledge lint` and the readers of the bundle would still see old files.
- **Copy the view's bundle.** The view holds proposals and stored items that the checkout does not.

- **Swap the manifest last.** The old manifest then still names the old pages, but not the new ones. When a document changes again before the next look, a new page is neither recorded nor wanted, and the bundle is held as before.

## Consequences

- **CPU.** On copies of three repositories, at a load of 41 to 49 on 10 cores:

  | Copy    | Files rebuilt | Rebuild, CPU seconds | A look that finds it current |
  | ------- | ------------- | -------------------- | ---------------------------- |
  | `argo`  | 14            | 4.7                  | 0.5 and 0.6                  |
  | `axli`  | 26            | 12.5                 | 1.8 and 2.4                  |
  | `lervo` | 107           | 35.1                 | 4.5 and 4.6                  |

  Once an hour at most, the three add up to 52 seconds an hour, or 1.5% of one core. The other repositories were not measured. ADR-1126 counted about 3% for the process before this work, and says that it gets less to do when it uses more than 5% over an installed day. If it does, the hour here is lengthened first. The process runs at utility priority, below what the owner runs.

- **Time in the slot.** The rebuild of the `lervo` copy took 214 seconds at that load. The snapshot scan and lifecycle recording of the other repositories wait for a later refresh meanwhile.
- **Memory.** The measuring process held 170 MB after the rebuild of the `argo` copy and 452 MB after that of `lervo`. What it adds to the installed process is not measured.
- **A killed rebuild leaves two folders.** Its `.lervo/state/knowledge/apply-*` stays until the next write that succeeds, and longer only when it holds bytes that are not Lervo's. The log then names it. The undo copy of ADR-0933 stays for its 30 days. The largest bundle measured is 13 MB, in `lervo`, and a folder holds at most what the write replaced and wrote. No checkout under `~/Lervo` had such a folder on 2026-12-30. The installed day counts them.
- **A page that a person edited keeps the whole bundle stale** until someone runs the command, which keeps a copy of the edit.

## Verification

- `apps/cli/test/checkout-bundle-refresh.test.ts` runs in a real repository: a changed document is followed with nothing for Git and no copy left; a half-written state ends as the whole one; an edited page and a tracked page each keep every file; the owner's hold, a blocked plan, and a failure change nothing.
- `apps/cli/test/resident-projection-prefetch.test.ts`: the hour, the revision, the retries, the order before the lifecycle, and one checkout at a time.
- `packages/repository-knowledge/test/unfinished-structural-writes.test.ts` stops a write before each of its moves, with files to create, update, and delete. The next write ends as an unbroken one does, also when the documents changed again and that write was stopped too.
- Real rebuilds of a scratch repository with 12 documents, caused by one new document, were ended with `SIGKILL` before each of their 17 moves and once after the last. The next look ended the work 18 of 18 times, the one after it found the bundle current, the pages equal those of an unbroken rebuild, and no `apply-*` folder was left. With another document added after the kill and a second kill half way, it did so 17 of 17 times.
- After install: `axli` and `argo` rebuilt once, `materialization_stale` gone from their health, and over one day the lines of the log, the CPU of the refresh process, and the `apply-*` folders (`pli_258bfe50`).
