# ADR-0872: Plan the instruction bridge after migration creates AGENTS.md

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0185](../0185-profiled-provider-instruction-bridge.md), [ADR-0469](../../../coordination/sync/0469-keep-background-knowledge-continuous-on-every-host.md) ([template seed roots](../../../coordination/sync/knowledge-ownership/seeding-a-missing-host.md))
Amended by: [ADR-0975](0975-own-a-root-entrypoint-only-while-its-bytes-are-recorded.md) (a generated `AGENTS.md` without a record is an included source)

## Context

ADR-0185 makes root `AGENTS.md` the canonical entrypoint and the Claude bridge its discovery adapter. The bridge plan accepts `AGENTS.md` only as an included instruction source or an exact recorded Lervo generation. With no `AGENTS.md` at all, it throws `knowledge_reconciliation_conflict`.

The entrypoint specification already gives that case to migration: the first migration creates a short `README.md` and `AGENTS.md` only when they are missing. The CLI follows that order. It plans the bridge only once structural migration is current.

Background convergence did not. `inspectRepositoryKnowledgeCurrency` planned the bridge next to the migration, and `discoverConvergenceBaseline` calls it at the start of every cycle. `verifyConvergenceLifecycle` also planned the bridge before the migration. A repository without `AGENTS.md` or `CLAUDE.md` failed every cycle before migration could create the entrypoint.

On the installed Mac, `kimjh96.github.io` has neither file and has never had one in its history. Its knowledge host log records 33 failures with this code from 2026-12-21T23:27Z to 2026-12-22T05:24Z, on 0.105.0 and 0.105.1.

## Decision

- While the structural migration plan creates the bridge profile's canonical path, the bridge waits. `planInstructionBridgeAfterMigration(migration, input)` returns no plan in that case and decides it from the migration plan alone. Otherwise it plans the bridge as before.
- `inspectRepositoryKnowledgeCurrency` reports `instruction_bridge_pending` for a waiting bridge, next to `knowledge_migration_pending`.
- `verifyConvergenceLifecycle` plans the migration first and then the bridge through the same function. A waiting bridge is not pending, so the migration applies and commits the generated `AGENTS.md`. The next `lifecycle_verification` plans the bridge from that snapshot.
- A delegation seeded from the continuity template keeps each template root that is present in the checkout or that the structural migration creates there. Before this, seeding kept present roots only. A repository without `AGENTS.md` then got a delegation without it, and `verifyConvergenceLifecycle` refused the migration that writes `AGENTS.md` with `knowledge_authority_unavailable`. A root that is neither present nor created is still dropped.
- Layout planning follows the same order. `planRepositoryInstructionRouteRefresh` refreshes the managed routes of an existing `AGENTS.md`. Where nothing stands at that path, it plans no refresh, and structural migration creates the file with its routes when it writes the repository's other generated files. Before this, one instruction or skill document was enough to fail the plan with `knowledge_reconciliation_conflict`. A file that is present but left out of the scan is still refused there.
- A repository that has `AGENTS.md` plans its bridge as before. A present `AGENTS.md` that is neither included nor an exact recorded generation still fails with `knowledge_reconciliation_conflict`. This ADR does not change what the bridge accepts. It changes only when the bridge is planned. [ADR-0975](0975-own-a-root-entrypoint-only-while-its-bytes-are-recorded.md) later includes a generated `AGENTS.md` that this checkout has no record of.

Out of scope: an `AGENTS.md` that is a symbolic link, or that Git ignores, is present but is not an included instruction source. The bridge still fails with `knowledge_reconciliation_conflict` there. This is the existing rule for a present file that Lervo does not own. Migration never replaces a present file, so the owner keeps that choice. On 2026-12-22, none of the 13 repositories in the Lervo projects location on the installed Mac had such an `AGENTS.md`: 11 had a plain file and 2 had none.

## Failure and privacy

No event, field, or failure code is added. The removed failure is the conflict raised for a missing entrypoint that migration would create. Migration writes only the generated `README.md` and `AGENTS.md` that it already creates when they are missing. It never overwrites an existing file.

## Verification

- `instruction-bridge-missing-canonical.test.ts` shows the bridge waits on a repository with no entrypoint and stops waiting once migration creates it. The resulting bridge plan is `review_required`. It also shows currency reports both pending reasons instead of throwing. Before this change the function does not exist, and the currency case fails with `knowledge_reconciliation_conflict`.
- `lifecycle-missing-canonical.test.ts` removes `AGENTS.md` from a delegated fixture, discovers a baseline, and runs `lifecycle_verification`. Migration creates the generated `AGENTS.md`, and the stage continues to another `lifecycle_verification`. Before this change it fails with the same conflict.
- In `lifecycle-missing-canonical.test.ts`, a template seed on a repository without `AGENTS.md` keeps the `AGENTS.md` root and drops an absent one. A lifecycle run with those roots then creates `AGENTS.md`. With the old seed the test fails.
- The same file shows the order: with `AGENTS.md` present, a pending bridge comes before a migration that has changes, and a parked exact bridge plan yields to that migration. Planning the migration first fails it, and so does ignoring the parking.
- `packages/repository-knowledge/test/repository-layout-missing-entrypoint.test.ts` covers layout planning: an absent file gives a `current` plan, a skill move creates the file with its routes, and an ignored file is refused. The first two fail without the layout planning change.
- On 2026-12-26, a development build ran two cycles in a new project whose setup nobody had committed ([ADR-0987](../../maintenance/cycle-observation/0987-run-upkeep-from-a-setup-nobody-committed.md)) and whose store held one owner rule. The view reads entrypoints only as committed, so it had no `AGENTS.md`. Both cycles ended `processed`, and no file of the project changed. Without the layout planning change, the cycle in the same project failed. The isolated home had no provider sign-in, so a cycle that ends in a provider's result was not observed. Installed behavior is not measured yet.
- Installed verification: on a build with this change, `kimjh96.github.io` logs no further `knowledge_reconciliation_conflict`. That repository has no convergence delegation, so where its next cycle stops is unknown until the build is installed.
