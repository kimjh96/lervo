# Knowledge store contract

Status: `active`
As of: 2026-11-30

This specification holds the mechanics of [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), which moves Lervo knowledge out of the repository into the Lervo store.

- This page: writes, versions, conflicts, the unreachable Hub, and multiple hosts.
- [Delivery](knowledge-store/delivery.md): what reaches an agent, when, within which bound, and where consequential actions are held.
- [Events](knowledge-store/events.md): every event's fields, privacy, and failure meaning.
- [Rule lifecycle](knowledge-store/rule-lifecycle.md): how an owner rule is sorted, weighted, measured, and consolidated, and its five states.
- [Migration](knowledge-store/migration.md): the inventory, migration phases, authority precedence, repository checks, and rollback.
- [Rollout](knowledge-store/rollout.md): the implementation pull requests and the documents each one updates.
- [The baseline](../../evidence/quality/knowledge-store-baseline.md): the numbers before the change and the checks that end it.

## Stores and writers

A store is the repository's existing event store and CAS at its evidence root: the main checkout that every linked worktree, ADE workspaces included, already records into. Every worktree of a checkout therefore reads the same version. The store folds its schema 19 events and writes only once the repository activates writer 19; before that each repository keeps its knowledge in its files. A second, separate checkout of the same project keeps its own history, like a second host.

| Setup                                       | Writer                                      | Readers                                         |
| ------------------------------------------- | ------------------------------------------- | ----------------------------------------------- |
| One checkout, no Hub                        | That checkout's store                       | Every session in the checkout and its worktrees |
| Hub connected                               | The Hub                                     | Each host's read-only replica                   |
| Several hosts or separate checkouts, no Hub | Each one's own store, as separate histories | Sessions in that checkout and its worktrees     |

"One writer" means one writer per store history. Two standalone hosts for one project hold two histories until they merge (see [Merging histories](#merging-histories)).

Each store also records, per repository, an authority of `repository` or `store`. Migration apply sets `store` ([migration window](knowledge-store/migration.md#migration-window)).

## Writes and conflicts

A write request carries:

- `requestId` and `origin`: `owner` for an owner statement captured by intake, or `lervo` for a derived write such as canonicalization.
- The item IDs it changes, and each item's new content hash.
- `baseVersion`, the version its author read.
- `afterRequestIds`, the same host's earlier requests that the writer has not yet replicated back to it. Under a Hub, the replica's `baseVersion` lags the host's own writes; this causal chain closes that gap.

The writer handles requests one at a time in the order it receives them. The effective base of a request is `baseVersion` plus every request in `afterRequestIds`.

- **No conflict:** every changed item has the same hash at the current version as at the effective base. The request becomes the next version.
- **Conflict on a rebuildable item** (catalog, normalization and canonicalization results, claims, relations, citations, freshness proposals): the request still applies in receipt order. The previous content stays in history.
- **A Lervo-derived write to an owner rule:** it never overrides an owner statement and never conflicts with one. If the owner text changed since its base, the writer drops it with `knowledge.write.failed` (`failureCode: base_superseded`, retryable), and the deriving stage runs again on the new text.
- **Conflict between two owner requests on an owner rule or correction:** the request does not replace the published item. The writer records `knowledge.store.conflict.recorded`, keeps both texts, and raises `knowledge_store_conflict` attention.

Capture time is kept for display and never orders writes, because Mac and WSL clocks can differ. A held write captured earlier but received later is handled by its `baseVersion` like any other request.

Retiring a rule is a change to that rule. A retire and an amend based on the same version therefore conflict, and a retired rule never comes back without the owner choosing it.

### While a conflict is open

- The published text stays in effect. Deliveries show the other text beside it as "pending owner choice, not in effect."
- Work continues. The conflict blocks no action.
- The owner resolves it in conversation. Intake records the choice as a write, and the writer records `knowledge.store.conflict.resolved`. The text not chosen stays in history.
- Owner statements made one after another on the same host never conflict, because each request's `afterRequestIds` names the one before, even before replication brings it back.
- A predecessor in `afterRequestIds` that was not applied, because it is itself an open conflict or still held, contributes nothing to the effective base. The later request is compared against `baseVersion` and the predecessors that were applied. When it changes the same rule, it therefore conflicts too and joins the same open choice, so the owner sees every pending text together.

## Merging histories

When a project with a standalone history joins a Hub, or a host imports another host's export, the two histories merge item by item:

- An item changed on one side only takes that change.
- A rebuildable item changed on both sides takes the side received last.
- An owner rule or correction changed differently on both sides becomes an open conflict, as above.

The writer records `knowledge.store.merged` with the resolved and conflicting item IDs, and tells the owner after the fact (ADR-0561).

## Hub unreachable

The Hub sends a heartbeat to each replica every 15 seconds. A replica treats the Hub as unreachable when its last heartbeat is more than 45 seconds old. No commit or tool call makes a synchronous Hub call to decide this.

The owner delegated this behavior to the product owner, who decided it on 2026-11-30:

- The current turn of every agent runs to completion against the read-only versioned copy. Every delivery says `Hub unreachable since <time>; v<n> may be behind`.
- A new owner rule or correction found by intake waits in the host's outbox as `knowledge.write.held` with reason `hub_unreachable`. Owner messages to agents that go through the Hub are held the same way. The owner is told they are held, not lost.
- No agent receives a held rule before reconnect, on that host included.
- When the Hub returns, held writes are sent in local order with their `baseVersion` and `afterRequestIds`, under the normal conflict rule. The resulting version reaches every working agent by change delivery at its next tool call, like any other rule change.

The consequential-action gate does not wait for the Hub, and it does not skip its comparison either. It compares the session's acknowledged rule-set digest with the replica's last one, which it reads locally without waiting, and holds a session that has not acknowledged it. Only the question of whether the Hub holds something newer stays open, recorded as `versionVerification: unverified`. Waiting for evidence that may never arrive would turn the gate into an indefinite admission gate.

## A host without a store

A host without the project's store or replica starts empty. Structural knowledge rebuilds from the repository's documents. The ADE, the CLI, and session start say: "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host."

`lervo knowledge store export` writes the complete history as one content-addressed bundle. `lervo knowledge store import --from <bundle>` merges it as described in [Merging histories](#merging-histories).
