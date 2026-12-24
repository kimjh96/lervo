# ADR-0937: Build knowledge on its own only over bytes Lervo knows

Status: `accepted`  
Date: 2026-12-24  
Amends: [ADR-0525](../0525-bootstrap-knowledge-in-a-fresh-clone.md) (when the automatic build applies its plan)  
Related: [ADR-0933](../../../operations/storage/0933-keep-no-copy-of-a-refresh-that-lervo-can-rebuild.md) (which bytes a plan knows as Lervo's own), [ADR-0708](../../store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (background work writes no checkout), pli_b4fe59f960b448701f70111f

## Context

Git ignores the generated pages under the publication root, so an edit to one exists only in the working tree. `lervo migrate knowledge` keeps a copy of an edited page and names its undo.

The automatic first build of ADR-0525 applied the same kind of plan without a copy. It asked only which folder a file is in and who generates it. A checkout reaches the case when `.lervo/state/knowledge` is deleted and the pages stay: the record of what Lervo generated is gone, and the next prompt builds again. A scene in a Git checkout showed the edited page rewritten, with no copy.

Background convergence does not have this problem. It runs in Lervo's own view of the repository, and nowhere before the repository's knowledge moves to the store.

## Decision

The automatic build applies its plan only when every operation creates a file, or replaces or deletes bytes that the plan knows as Lervo's own (`replacesLervoBytes`). Otherwise it changes nothing and records `deferred` with the reason `unrecorded_bytes_in_plan`.

The next prompt then tells the agent to run `lervo migrate knowledge` and apply its plan. That command keeps a copy of what it replaces and names the undo. The owner does not have to decide anything.

`replacesOnlyLervoBytes` in `packages/repository-knowledge/src/knowledge-build-state.ts` holds the rule for the automatic build and for the backup decision of ADR-0933.

## Alternatives

- **Take a backup in the automatic build.** The build runs detached and nobody reads its output, so the undo would need its own later notice.
- **Compare the page with a new rendering.** An older generation of Lervo's and a person's edit both differ from it, so the comparison cannot tell them apart.

## Consequences

- A checkout that lost its state and kept outdated pages also waits for the command, even when nobody edited them. The plan cannot tell the two cases apart.
- A fresh clone has none of these pages, so it still builds on its own.

## Verification

- `apps/cli/test/knowledge-bootstrap.test.ts` edits a page, deletes the state, and runs the build: the page keeps its bytes, and the notice names the command.
- `packages/repository-knowledge/test/knowledge-build-state.test.ts` covers which operations replace only Lervo's bytes.
