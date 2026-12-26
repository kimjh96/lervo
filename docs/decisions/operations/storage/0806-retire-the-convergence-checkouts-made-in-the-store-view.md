# ADR-0806: Retire the convergence checkouts made in the store view

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0518](0518-retire-settled-convergence-checkouts-on-every-host.md) (where a retirable checkout may sit, and what `lervo state prune` leaves alone)
Amended by: [ADR-0961](0961-retire-an-integrated-checkout-once-its-stage-is-recorded.md) (`integration_recorded` is a fourth reason to retire a checkout)
Related: [ADR-0687](../../knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [knowledge store contract](../../../specifications/knowledge/knowledge-store.md#convergence-under-store-authority)

## Context

Under `store` authority, convergence runs in the checkout's view at `.lervo/state/knowledge/store-view/tree`, with storage paths rooted at the view and the checkout's events, artifacts, and leases. Provisioning builds each private checkout from the storage's repository root, so the view's convergence put its checkouts under `store-view/tree/.lervo/state/knowledge/convergence-workspaces/`.

ADR-0518 retention runs in the worker cycle with the checkout's storage. It accepted a record only when the record's path was the exact private path under the checkout's own root. A checkout made in the view never matched, so its retirement decision was always empty. On 2026-12-09 the main `lervo` checkout on the Mac held 18 integrated workspace records under the view, about 14 GB, while every record of the same coordination home under the checkout root had been removed.

`lervo state prune` had the same blind spot. Its inventory excluded `knowledge/convergence-workspaces` but walked into `knowledge/store-view`, met pnpm's `node_modules` links inside the view's checkouts, and rejected the whole plan.

## Decision

- Provisioning and retention compute a private checkout's path with one function, `convergenceWorkspacePath(root, assignment, lease generation, kind)`.
- Retention accepts a record whose path is that path under any root convergence runs in for the checkout: the checkout itself and its view. The view counts whether or not `view.json` registers it now, because a view removed and rebuilt leaves the records of the checkouts it held. Everything else in ADR-0518 stays: the three reasons, eight per cycle, the fence before removal, and marker-checked forced removal.
- `lervo state prune` excludes `knowledge/store-view` from its inventory. View sync owns the view worktree, and ADR-0518 retention owns the checkouts inside it.
- The view keeps its own checkouts. Moving them under the checkout root would split one run's state between two roots, and the specification places every writer of the view's stages inside the view.

## Consequences

The 18 stranded checkouts on the Mac are retired by the worker cycle once a release with this change runs there, at eight per cycle. No checkout is removed by hand. `lervo state prune` works again in a checkout that has a store view.

## Verification

- A decision-table test retires an integrator checkout under the view and refuses a path under another checkout's view or nested below the view's own private root.
- A runtime test runs convergence in a real view under `store` authority, then runs retention with the checkout's storage, as the worker cycle does. It shows every checkout removed from disk and from `git worktree list`, and a second pass retiring nothing. With retention restricted to the checkout root, the test fails.
- A state-retention test shows a prune plan beside a view whose convergence checkout contains a symbolic link.
