# Knowledge store contract

Status: `proposed`
As of: 2026-11-30

This specification holds the mechanics of [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), which moves Lervo knowledge out of the repository into the Lervo store.

- This page: writes, versions, conflicts, the unreachable Hub, and multiple hosts.
- [Delivery](knowledge-store/delivery.md): what reaches an agent, when, within which bound, and where consequential actions are held.
- [Events](knowledge-store/events.md): every event's fields, privacy, and failure meaning.
- [Migration](knowledge-store/migration.md): the inventory, migration phases, repository checks, rollback, implementation order, and documents to update.
- [The baseline](../../evidence/quality/knowledge-store-baseline.md): the numbers before the change and the checks that end it.

## Stores and writers

A store is host-scoped, under the Lervo home and keyed by project ID, built on the existing SQLite event store and CAS adapters. Every checkout and worktree of the project on that host reads it. It is not a checkout's `.lervo/data`.

| Setup                 | Writer                                       | Readers                       |
| --------------------- | -------------------------------------------- | ----------------------------- |
| One host, no Hub      | That host's store                            | Every session on that host    |
| Hub connected         | The Hub                                      | Each host's read-only replica |
| Several hosts, no Hub | Each host's own store, as separate histories | Sessions on the same host     |

"One writer" means one writer per store history. Two standalone hosts for one project hold two histories until they merge (see [Merging histories](#merging-histories)).

Each store also records, per repository, an authority of `repository` or `store`. Migration apply sets `store` ([migration window](knowledge-store/migration.md#migration-window)).

## Writes and conflicts

A write request carries `requestId`, the item IDs it changes, each item's new content hash, and `baseVersion`, the version its author read. The writer handles requests one at a time in the order it receives them.

- **No conflict:** every changed item has the same hash at the current version as at `baseVersion`. The request becomes the next version.
- **Conflict on a rebuildable item** (catalog, normalization and canonicalization results, claims, relations, citations, freshness proposals): the request still applies in receipt order. The previous content stays in history.
- **Conflict on an owner rule or correction:** the request does not replace the published item. The writer records `knowledge.store.conflict.recorded`, keeps both texts, and raises `knowledge_store_conflict` attention.

Capture time is kept for display and never orders writes, because Mac and WSL clocks can differ. A held write captured earlier but received later is handled by its `baseVersion` like any other request.

Retiring a rule is a change to that rule. A retire and an amend based on the same version therefore conflict, and a retired rule never comes back without the owner choosing it.

### While a conflict is open

- The published text stays in effect. Deliveries show the other text beside it as "pending owner choice, not in effect."
- Work continues. The conflict blocks no action.
- The owner resolves it in conversation. Intake records the choice as a write, and the writer records `knowledge.store.conflict.resolved`. The text not chosen stays in history.
- Owner statements made one after another on the same host never conflict, because each one's `baseVersion` already includes the one before.

## Merging histories

When a project with a standalone history joins a Hub, or a host imports another host's export, the two histories merge item by item:

- An item changed on one side only takes that change.
- A rebuildable item changed on both sides takes the side received last.
- An owner rule or correction changed differently on both sides becomes an open conflict, as above.

The writer records `knowledge.store.merged` with the resolved and conflicting item IDs, and tells the owner after the fact (ADR-0561).

## Hub unreachable

A replica treats the Hub as unreachable when its last Hub heartbeat is older than three heartbeat intervals. No commit or tool call makes a synchronous Hub call to decide this.

While the Hub is unreachable:

- The replica is read-only, and every delivery says `Hub unreachable since <time>; v<n> may be behind`.
- A new owner rule or correction found by intake becomes a provisional local version `v<n>+local.<k>`. It is delivered at once on that host, marked provisional, and the host's gate compares acknowledgements against it.
- The write waits in the host's outbox, recorded as `knowledge.write.held` with reason `hub_unreachable`, and the owner is told it is held, not lost.
- When the Hub returns, provisional writes are sent in local order with their `baseVersion`. The normal conflict rule applies. The Hub version then replaces the provisional one.
- Other hosts see a provisional rule only after the Hub accepts it.

The consequential-action gate does not wait for the Hub. It allows the action and records `versionVerification: unverified`, or `provisional` when it compared against a provisional version. Waiting for evidence that may never arrive would turn the gate into an indefinite admission gate.

## A host without a store

A host without the project's store or replica starts empty. Structural knowledge rebuilds from the repository's documents. The ADE, the CLI, and session start say: "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host."

`lervo knowledge store export` writes the complete history as one content-addressed bundle. `lervo knowledge store import --from <bundle>` merges it as described in [Merging histories](#merging-histories).
