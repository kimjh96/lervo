# Knowledge store contract

Status: `active`
As of: 2026-12-01

This specification holds the mechanics of [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), which moves Lervo knowledge out of the repository into the Lervo store.

- This page: writes, versions, conflicts, the unreachable Hub, and multiple hosts.
- [Delivery](knowledge-store/delivery.md): what reaches an agent, when, within which bound, and where consequential actions are held.
- [Events](knowledge-store/events.md): every event's fields, privacy, and failure meaning.
- [Rule lifecycle](knowledge-store/rule-lifecycle.md): how an owner rule is sorted, weighted, measured, and consolidated, and its five states.
- [Migration](knowledge-store/migration.md): the inventory, migration phases, authority precedence, repository checks, and rollback.
- [Rollout](knowledge-store/rollout.md): the implementation pull requests and the documents each one updates.
- [The baseline](../../evidence/quality/knowledge-store-baseline.md): the numbers before the change and the checks that end it.

## Stores and writers

A store is host-scoped: an event store and CAS at `knowledge/<projectId>/` in this user's Lervo state directory, built on the existing SQLite event store and CAS adapters. That directory is the one `LERVO_USER_STATE_DIRECTORY` overrides and the knowledge resident is configured with, so the CLI and the resident open one store, and no new setting exists for it. Every checkout and worktree of the project on that host, ADE workspaces included, reads the same store, so one project on one host reads one version. A store inside a checkout's `.lervo/state` would split between two clones on one host, vanish on a fresh clone, and be deleted with the checkout. The store folds its schema 19 and 20 events and writes only once the repository activates writer 20; before that each repository keeps its knowledge in its files.

Lervo home is the user-state directory the Lervo resolver returns (macOS `~/Library/Application Support/Lervo`, Linux and WSL `~/.local/state/lervo`, or `$XDG_STATE_HOME/lervo` when that is set), unless `LERVO_USER_STATE_DIRECTORY` names another absolute path, as the knowledge host service's configuration may; `~/.lervo` holds working files only. Owner rules that place state "under the Lervo home" mean this directory (product owner, 2026-12-01).

| Setup                 | Writer                                       | Readers                       |
| --------------------- | -------------------------------------------- | ----------------------------- |
| One host, no Hub      | That host's store                            | Every session on that host    |
| Hub connected         | The Hub                                      | Each host's read-only replica |
| Several hosts, no Hub | Each host's own store, as separate histories | Sessions on the same host     |

Each clone of a project still activates its own event writer. Once the project's authority is `store`, a clone whose writer is older than schema 20 cannot write the store, and its own rule files are read by no one. An owner rule captured there is held in that clone's capture queue with `knowledge_writer_upgrade_pending` attention ("applies after this checkout upgrades") and retried when the follower activates schema 20 there. It is never dropped and never written where no reader looks (product owner, 2026-12-01).

Every writer of Lervo knowledge asks `knowledgeOwnerWriteRoute` where to write before it writes:

| Writer                             | `repository`                           | `store`                                                                                                                       | `held`                                                                              |
| ---------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Intake (owner rules)               | The rule file, committed as before     | One version with the rule, its profile, and its lifecycle events; any branch                                                  | Stays queued with `knowledge_writer_upgrade_pending` attention; retried every cycle |
| Practice (learned skills)          | The skill file, committed as before    | A `learned_skill` item; a name a skill people wrote takes is refused with `skill_name_taken`                                  | Waits a minute at a time with `knowledge_writer_upgrade_pending`                    |
| Freshness                          | The document edit, committed as before | A `document_proposal` item and `knowledge.proposal.recorded` (`stored`); the document is not written                          | The candidate stays verified                                                        |
| Canonicalization and normalization | As before                              | Reviewed drafts and normalized documents as `document_proposal` items, the records as `normalization_result` items; see below | Wait as `knowledge_writer_upgrade_pending`                                          |

Canonicalization and normalization under `store` write no repository byte ([ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)):

- A reviewed change to a document becomes one `document_proposal` item per document and kind (`canonicalization` or `normalization`), so a newer proposal replaces the one it supersedes. The item is a small manifest (`documentPath`, `baseContentHash`, `contentHash`, `frozenListRemovals`); the proposed bytes are in the store's CAS under `contentHash`, because a document can be larger than one item. `frozenListRemovals` names the `.prettierignore` frozen-list lines applying the proposal deletes in the same change, because that list only shrinks ([migration](knowledge-store/migration.md#prettier)); a freshness proposal carries the same field beside its verified candidate.
- A normalization record becomes the store's `normalization_result` item under the digest of its repository path, the same item a migrated record file becomes. Convergence reads pending documents from these records and ignores record files left in the checkout. A record settles its source while the source keeps the bytes it was proposed for, so the document is not normalized again while its proposal waits; an edit since makes it stale and pending again.
- A normalization proposal records `knowledge.proposal.recorded` with `state: stored`. Schema 20 admits no `canonicalization` kind for that event, so a canonical proposal is a store item without it until a later schema admits the kind.
- Lervo writes no file Git tracks, judged by Git's own ignore rules (`git check-ignore`, which never reports a tracked file as ignored). A lifecycle plan whose every changed path is untracked and ignored still applies: Lervo's private `.lervo/state/` and a generated projection the repository ignores, such as `docs/knowledge/`. A fresh clone after the cleanup pull request therefore rebuilds them instead of waiting on `knowledge_migration_pending`. A plan that changes a tracked file, such as a layout move, an instruction bootstrap, or a bridge update of `AGENTS.md`, is not applied; lifecycle verification reports it pending with its currency reason, and that obligation waits for attention. A check that cannot run applies nothing.
- No integration workspace, ref, or `Lervo Knowledge` commit is made.
- Each write's request ID names the store version it was decided on, so storing one result, another, and the first again is three writes, and the store keeps the last.
- Until the commit gate offers proposals, a stored proposal whose document does not hold the proposed bytes is Lervo debt: `knowledge_proposal_pending` operating attention ([report contract](../execution/operating-attention/report-contract.md)) and the convergence status's `pendingProposals`, each with the count per kind and the oldest one's age. A current convergence state therefore never hides proposals that are waiting.

Intake plans an owner statement against the store's rules, not the files left in the checkout until its cleanup pull request merges. A rule that is not active reads as absent there, so restating it, or returning to its earlier wording, reactivates it with its event instead of reading as already covered.

A write that changes a rule's profile is decided on the profile its author read. If another write changed that profile since, the request fails as `base_superseded`, whatever its origin, and its writer decides it again on the new profile. A state change therefore never lands without its event, and no write replaces a change it never saw.

Nothing parks a writer: the folder-capacity parking of owner rules is removed. A store that cannot be read leaves the route unknown, so a writer neither guesses `repository` nor writes; convergence reports `knowledge_store_unreadable`.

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
- **Conflict between two owner requests on an owner rule or correction:** the later owner statement is in effect, as the owner decided on 2026-11-30. The writer publishes the request it receives later, records `knowledge.store.conflict.recorded` and `knowledge.store.conflict.resolved` with the earlier text as discarded, and tells the owner after the fact which text replaced which, with the undo. Nothing waits for the owner.

Capture time is kept for display and never orders writes, because Mac and WSL clocks can differ. "Later" therefore means later in the writer's receipt order. On one host that is the order the owner spoke, through `afterRequestIds`. Across hosts, a held write captured earlier but received later counts as later; that is nearly the only way spoken and received order differ. The notice then shows both texts and says the later one waited while the Hub was unreachable, which it reads from that request's `knowledge.write.held`, so the owner can restate the one meant.

Retiring a rule is a change to that rule. A retire and an amend based on the same version therefore conflict and resolve the same way: the later request is in effect.

### After a conflict

- Work never waits. The later text is in effect from the version that publishes it.
- The earlier text stays in history. `lervo knowledge rules restore <rule-id> --version <n>` brings it back as a new write, which the owner can also do by restating it.
- Owner statements made one after another on the same host never conflict, because each request's `afterRequestIds` names the one before, even before replication brings it back.
- A predecessor in `afterRequestIds` that was not applied, because it is still held, contributes nothing to the effective base. The later request is compared against `baseVersion` and the predecessors that were applied.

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

A host without the project's store or replica starts empty. Structural knowledge rebuilds from the repository's documents. A host is fresh when the repository's policy says `knowledge.authority: store` and its store never recorded a migration for that repository. There, the CLI (`lervo knowledge rules`, `lervo knowledge lint` as `knowledge_store_empty_host`) and session start say: "This host has no Lervo knowledge yet. Import the store from another host: run `lervo knowledge store export` there, then `lervo knowledge store import --from <bundle>` here." [ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, so the notice no longer offers one. The ADE reads the same check from `repository.list`'s `knowledgeEmptyHost` and says "No Lervo knowledge yet" in the sidebar footer, with the export and import as its detail ([Lervo ADE patterns](../execution/product-surfaces/ade-design-patterns.md), "Sidebar footer notices").

`lervo knowledge store export` writes the complete history as one content-addressed bundle: the store's version, conflict, acknowledgement, and migration events, and every content they name, with the bundle's sha256 in its file name. `lervo knowledge store import --from <bundle>` merges it as described in [Merging histories](#merging-histories), with each version history compared by its manifest digests to find what both share. Owner rules are written as owner statements based on that shared version, so the writer's own conflict rule puts the imported text in effect and records the replaced text as `knowledge.store.conflict.recorded` and `resolved`. Rebuildable items apply on the current version. Migration phases the bundle carries are recorded, so an imported migration sets the same authority. Importing the same bundle again changes nothing.
