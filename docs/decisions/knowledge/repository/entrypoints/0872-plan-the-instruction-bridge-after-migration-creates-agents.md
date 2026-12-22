# ADR-0872: Plan the instruction bridge after migration creates AGENTS.md

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0185](../0185-profiled-provider-instruction-bridge.md)

## Context

ADR-0185 makes root `AGENTS.md` the canonical entrypoint and the Claude bridge its discovery adapter. The bridge plan accepts `AGENTS.md` only as an included instruction source or an exact recorded Lervo generation. With no `AGENTS.md` at all, it throws `knowledge_reconciliation_conflict`.

The entrypoint specification already gives that case to migration: the first migration creates a short `README.md` and `AGENTS.md` only when they are missing. The CLI follows that order. It plans the bridge only once structural migration is current.

Background convergence did not. `inspectRepositoryKnowledgeCurrency` planned the bridge next to the migration, and `discoverConvergenceBaseline` calls it at the start of every cycle. `verifyConvergenceLifecycle` also planned the bridge before the migration. A repository without `AGENTS.md` or `CLAUDE.md` failed every cycle before migration could create the entrypoint.

On the installed Mac, `kimjh96.github.io` has neither file and has never had one in its history. Its knowledge host log records 33 failures with this code from 2026-12-21T23:27Z to 2026-12-22T05:24Z, on 0.105.0 and 0.105.1.

## Decision

- While the structural migration plan creates the bridge profile's canonical path, the bridge waits. `planInstructionBridgeAfterMigration(migration, input)` returns no plan in that case and decides it from the migration plan alone. Otherwise it plans the bridge as before.
- `inspectRepositoryKnowledgeCurrency` reports `instruction_bridge_pending` for a waiting bridge, next to `knowledge_migration_pending`.
- `verifyConvergenceLifecycle` plans the migration first and then the bridge through the same function. A waiting bridge is not pending, so the migration applies and commits the generated `AGENTS.md`. The next `lifecycle_verification` plans the bridge from that snapshot.
- A repository that has `AGENTS.md` plans its bridge as before. A present `AGENTS.md` that is neither included nor an exact recorded generation still fails with `knowledge_reconciliation_conflict`. This ADR does not change what the bridge accepts. It changes only when the bridge is planned.

## Failure and privacy

No event, field, or failure code is added. The removed failure is the conflict raised for a missing entrypoint that migration would create. Migration writes only the generated `README.md` and `AGENTS.md` that it already creates when they are missing. It never overwrites an existing file.

## Verification

- `instruction-bridge-missing-canonical.test.ts` shows the bridge waits on a repository with no entrypoint and stops waiting once migration creates it. The resulting bridge plan is `review_required`. It also shows currency reports both pending reasons instead of throwing. Before this change the function does not exist, and the currency case fails with `knowledge_reconciliation_conflict`.
- `lifecycle-missing-canonical.test.ts` removes `AGENTS.md` from a delegated fixture, discovers a baseline, and runs `lifecycle_verification`. Migration creates the generated `AGENTS.md`, and the stage continues to another `lifecycle_verification`. Before this change it fails with the same conflict.
- Installed verification: on a build with this change, `kimjh96.github.io` logs no further `knowledge_reconciliation_conflict`. That repository has no convergence delegation, so where its next cycle stops is unknown until the build is installed.
