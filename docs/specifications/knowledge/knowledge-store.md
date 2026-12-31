# Knowledge store contract

Status: `active`
As of: 2026-12-01

This specification holds the mechanics of [ADR-0687](../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), which moves Lervo knowledge out of the repository into the Lervo store.

- This page: writes, versions, conflicts, the unreachable Hub, and multiple hosts.
- [Delivery](knowledge-store/delivery.md): what reaches an agent, when, within which bound, and where consequential actions are held.
- [Events](knowledge-store/events.md): every event's fields, privacy, and failure meaning.
- [Rule lifecycle](knowledge-store/rule-lifecycle.md): how an owner rule is sorted, weighted, measured, and consolidated, and its five states.
- [Agent memory entries](knowledge-store/agent-memory-entries.md): an agent's memory as `agent_memory` items, their evidence, capture, delivery, and recall, and the `lervo agent memory` commands.
- [Agent commitments](knowledge-store/agent-commitments.md): what is left of them until they move to [work records](work-records.md).
- [Commitment events](knowledge-store/commitment-events.md): the five ADR-0696 events at schema 21, their fields, privacy, and failure meaning.
- [Migration](knowledge-store/migration.md): the inventory, migration phases, authority precedence, repository checks, and rollback.
- [Rollout](knowledge-store/rollout.md): the implementation pull requests and the documents each one updates.
- [Pre-store code removal](knowledge-store/pre-store-removal.md): what ADR-0708 removes, what the migration keeps, and how each removal step is verified.
- [The baseline](../../evidence/quality/knowledge-store-baseline.md): the numbers before the change and the checks that end it.

## Stores and writers

A store is host-scoped: an event store and CAS at `knowledge/<projectId>/` in this user's Lervo state directory, built on the existing SQLite event store and CAS adapters. That directory is the one `LERVO_USER_STATE_DIRECTORY` overrides and the knowledge resident is configured with, so the CLI and the resident open one store, and no new setting exists for it. Every checkout and worktree of the project on that host, ADE workspaces included, reads the same store, so one project on one host reads one version. A store inside a checkout's `.lervo/state` would split between two clones on one host, vanish on a fresh clone, and be deleted with the checkout. The store folds its schema 19 and 20 events and writes only once the repository activates writer 20; before that each repository keeps its knowledge in its files. A process that folds the ledger far past the last kept fold keeps its fold beside the store, at `<store directory>/ledger/fold-<code>.json`, so the next new process with the same fold rules starts from it, also after an install ([ADR-1017](../../decisions/knowledge/store/ledger/1017-name-the-knowledge-ledger-fold-by-its-rules.md)). Code with other rules has a file of its own ([ADR-0969](../../decisions/knowledge/store/ledger/0969-keep-each-codes-knowledge-ledger-fold-in-its-own-file.md)). That file is a rebuildable projection, checked against the ledger before use ([the Git hook gate](knowledge-store/agent-memory-performance.md#the-git-hook-gate)). A read of one agent's memory uses rows of that agent instead, at `<store directory>/agent-memory/rows-2.sqlite` ([ADR-1116](../../decisions/knowledge/store/ledger/1116-keep-one-agents-part-of-the-knowledge-ledger-as-rows.md)), with an index of the words of its texts ([ADR-1135](../../decisions/knowledge/store/ledger/1135-search-an-agents-memory-by-an-index-of-its-words.md)).

Lervo home is the user-state directory the Lervo resolver returns (macOS `~/Library/Application Support/Lervo`, Linux and WSL `~/.local/state/lervo`, or `$XDG_STATE_HOME/lervo` when that is set), unless `LERVO_USER_STATE_DIRECTORY` names another absolute path, as the knowledge host service's configuration may; `~/.lervo` holds working files only. Owner rules that place state "under the Lervo home" mean this directory (product owner, 2026-12-01).

| Setup                 | Writer                                       | Readers                       |
| --------------------- | -------------------------------------------- | ----------------------------- |
| One host, no Hub      | That host's store                            | Every session on that host    |
| Hub connected         | The Hub                                      | Each host's read-only replica |
| Several hosts, no Hub | Each host's own store, as separate histories | Sessions on the same host     |

Today only the first setup runs: [ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub and every other host. What this page says of a Hub, a replica, or a second host is the contract for a rebuilt Hub.

Each clone of a project still activates its own event writer. Once the project's authority is `store`, a clone whose writer is older than schema 20 cannot write the store, and its own rule files are read by no one. An owner rule captured there is held in that clone's capture queue with `knowledge_writer_upgrade_pending` attention ("applies after this checkout upgrades") and retried when the follower activates schema 20 there. It is never dropped and never written where no reader looks (product owner, 2026-12-01).

Every writer of Lervo knowledge asks `knowledgeOwnerWriteRoute` where to write before it writes. `repository` means the knowledge has not moved to the store, and Lervo's own stages commit nothing there ([ADR-0708](../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md)); intake and practice keep their files until its step 4. Lervo moves such a repository by itself, at its start or at the next routine upgrade ([ADR-0935](../../decisions/knowledge/store/move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md)):

| Writer                             | `repository`                                | `store`                                                                                                                                  | `held`                                                                               |
| ---------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Intake (owner rules)               | The rule file, committed as before          | One version with the rule, its profile, and its lifecycle events; any branch                                                             | Stays queued with `knowledge_writer_upgrade_pending` attention; retried every cycle  |
| Practice (learned skills)          | The skill file, committed as before         | A `learned_skill` item; a name a skill people wrote takes is refused with `skill_name_taken`                                             | Waits a minute at a time with `knowledge_writer_upgrade_pending`                     |
| Freshness                          | No cycle runs; it waits for the move        | Runs in the checkout's convergence view, where its applied edit becomes a document proposal through harvest; the checkout is not written | The candidate stays verified; below event writer 21 under `store`, no cycle runs     |
| Canonicalization and normalization | Wait as `knowledge_store_migration_pending` | Run in the checkout's convergence view; harvest stores items and `document_proposal` items ([below](#convergence-under-store-authority)) | Wait as `knowledge_writer_upgrade_pending`, also on a schema 20 writer under `store` |

## Convergence under store authority

Under `store` authority, canonicalization and normalization keep running, but they never write the checkout. The one thing background work writes there is the generated knowledge that Git ignores: at most once an hour, the process that refreshes repository health rebuilds it from the checkout's present files (`apps/cli/src/checkout-bundle-refresh.ts`, [ADR-1139](../../decisions/knowledge/maintenance/preparation/1139-rebuild-a-checkouts-generated-knowledge-where-its-health-is-refreshed.md)). It leaves the bundle as it is when that would change a file that Git tracks or that someone edited. Each checkout that runs convergence has a convergence view: a linked worktree at `.lervo/state/knowledge/store-view/tree`, registered in `view.json` beside it.

- **Base.** The view's HEAD is a base commit built from plumbing on the checkout's committed HEAD, or on the base branch while the checkout is on another branch or a detached HEAD ([ADR-0610](../../decisions/knowledge/maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md)). A checked-out default branch without the Lervo setup gives way to the base of its proposals when that holds it. While neither does, the base branch is the one the store was moved from; when no branch holds it, the base is built on a commit no branch names, which adds the checkout's uncommitted `.lervo/` setup to the committed files, and the view stops with `knowledge_store_view_setup_uncommitted` only when the checkout has none to read, or when the setup is committed where the view may not start from ([ADR-0942](../../decisions/knowledge/maintenance/cycle-observation/0942-start-upkeep-from-the-branch-that-holds-the-setup.md), [ADR-0987](../../decisions/knowledge/maintenance/cycle-observation/0987-run-upkeep-from-a-setup-nobody-committed.md)). The base holds:
  - every store item that is a repository file, written at its former path;
  - every owner rule that is not retired or superseded;
  - every document proposal still pending against those committed bytes, except the parts of a split whose source a commit wrote whole again or removed;
  - the repository policy at `repository` authority;
  - no other file under a moved root or `docs/instructions/generated/`, such as one left before the cleanup merges or one whose item the store removed.

  `packages/repository-knowledge-runtime/src/knowledge-store-view-base-commit.ts` builds the base commit. It writes only the contents the repository's object store does not hold yet, so a store version that changes a few documents costs a few writes, not one for every document the store holds.

  A file the checkout already holds keeps its mode in the base. The base commit takes the date of the commit it is built on. A bridge record in the base names the entrypoint bytes the base holds, pending proposals included ([ADR-0912](../../decisions/knowledge/repository/entrypoints/0912-rebind-the-instruction-bridge-in-the-change-that-rewrites-its-entrypoint.md)).

  Convergence there reads what a repository-authority checkout would hold, so every reader, `lervo knowledge lint`, and the verification suites run unchanged. The checkout's uncommitted edits never enter the view, except that setup: under `store` authority, convergence and freshness evaluate committed content only. The view moves only when its base's content changes, so a harvest that already stored a result opens no new obligation. A move runs `git clean -fd`, which removes untracked results and keeps ignored state, and keeps the checkout's own state also where no committed `.lervo/.gitignore` names it. Verification runs at the view root because its result binds the view's exact bytes, so a suite that installs or builds in a linked worktree, as `repository.default.v9` does, leaves its ignored outputs, `node_modules` links included, in the view tree. No checkout-side walk enters the view's source tree: CAS retention reads only the view's own `.lervo` ([ADR-0713](../../decisions/knowledge/repository/layout/0713-hold-only-the-registry-file-lervo-cannot-read.md)).

- **Writers in the view.** A root inside a registered view, including a canonical workspace under the view's state, gets the `view` route: its writers write files there, and only harvest writes the store. Freshness also runs in the view, and repository health reads its state there. There it applies every verified hunk whose cross-check is satisfied, user-owned ones included, because an apply in the view only becomes a proposal. Queued convergence does not hold it back; a stage in flight does ([ADR-0909](../../decisions/knowledge/documents/freshness/0909-apply-freshness-edits-in-the-store-view-beside-queued-convergence.md)). Reverse header lines ([ADR-0631](../../decisions/knowledge/documents/links/0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md)) apply there the same way, without the commit they need in a checkout, from the back-link step, which runs there whenever no convergence stage is in flight ([ADR-0852](../../decisions/knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md)). Practice and intake refuse a view root with `knowledge_store_view_root`, and authority agreement lint skips it. A lifecycle effect, such as a layout move or an instruction bootstrap, applies in the view without a commit and without [ADR-0610](../../decisions/knowledge/maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md)'s base-branch rule, and reports `store_view` as its commit. The view is detached by design and holds no owner work. Its base is the undo point, and harvest carries the change. Held to that rule, every lifecycle effect under `store` would wait as `not_on_base` forever, and convergence would stay `knowledge_lifecycle_blocked`. The view runs under the checkout's reviewed delegation, copied byte for byte, so every delegation hash convergence records there is one the parent reviewed. The verification suites that delegation binds are read from the checkout's working tree, where the delegation got their hashes, and run at the view root. A suite Lervo installed or the owner has not committed is therefore found, and never enters the view ([ADR-0655](../../decisions/knowledge/semantics/0655-give-a-repository-without-a-suite-a-default-knowledge-suite.md)). Its integration ref is the delegation's own. The checkout runs no convergence under `store`. The ref is reset to the base on each move, and deleted when the view is retired, so repository authority starts it again from the checkout's HEAD. Events, artifacts, and leases are the checkout's. So are the private checkouts convergence provisions under the view's state: the checkout's retention retires them as its own ([ADR-0518](../../decisions/operations/storage/0518-retire-settled-convergence-checkouts-on-every-host.md)), because provisioning and retention read their path from one function, and `lervo state prune` leaves the whole view to its lifecycle. Under `store`, every reader of what the view's stages write reads the view: `lervo knowledge convergence status`, freshness attention, and `lervo knowledge freshness status`, `review`, and `acknowledge`. A linked worktree runs neither stage and has no view, so these readers read its main checkout's view, under the main checkout's route; its own `.lervo/state` is never written by a cycle. `acknowledge` from a linked worktree takes the main checkout's freshness lock and wakes the main checkout's cycle, as the stage there does. A root inside a view, such as a worker workspace there, reads its own state and never another view. `lervo knowledge freshness revert` refuses there with `candidate_not_reviewable`, because an apply in the view reaches the repository only as a proposal, and `lervo knowledge proposal decline` undoes it.
- **Harvest.** Harvest is the only writer of convergence and freshness results to the store. After each turn it compares the view's working tree with its base and writes versions of at most 200 changes, then moves the view to what the store now holds. A version never splits a normalization record from its source and outputs, nor a bridge record from its entrypoints. An entrypoint that changed alone takes its rebound record into the same version. A record the base rebound is settled in the same way, though the view's tree did not change: its proposal is stored, rewritten, or withdrawn.
  - Every changed path goes to exactly one place: a store item, a proposal, or attention. Nothing is dropped silently.
  - A file under a moved root becomes its item: `<kind>_<digest of the path>`. An item without an alias gets a `knowledge_path` item that names its path, written in the same version. Where both name an item, the `knowledge_path` item wins.
  - A document the ownership registry does not mark `lervo_generated`, including one with managed blocks, becomes a document proposal.
  - So do `.lervo/knowledge/document-layout.yaml`, a record under `.lervo/knowledge/instruction-bridges/`, and a file the registry marks `lervo_generated` outside every inventory root. Lervo's own layout moves, instruction bootstraps, and bridge updates write these files, and under `store` authority each change lands only once its proposal is applied with `lervo knowledge proposal apply`. A layout move is a proposal that deletes the old path and one that creates the new path; applying creates the new path's folder (`pli_125217f2`).
  - Some paths are skipped and reported as attention, once per path and content:
    - an owner rule or learned skill file (`knowledge_store_view_rule_effect`), which normalization never chooses, by the same rule ([ADR-1029](../../decisions/knowledge/semantics/normalization/1029-never-normalize-a-document-the-store-harvest-refuses.md));
    - any other Lervo-managed file that stays in the repository, such as a role or the terminal hook launcher (`knowledge_store_view_stays_effect`);
    - a `.lervo/knowledge` path the inventory does not name (`knowledge_store_view_path_unknown`);
    - an item over 64 KiB (`knowledge_store_view_item_too_large`);
    - a link (`knowledge_store_view_path_unsupported`);
    - the rest of a group with a skipped member (`knowledge_store_view_group_skipped`).
- **Holds.** Harvest needs event writer schema 21 for `knowledge_path` items and `canonicalization` proposals. Below 21, convergence waits as `knowledge_writer_upgrade_pending`. An effect still in flight is harvested next turn. An effect that stopped part-way is settled in the view: its record puts its files back, or, when it cannot, the view's files return to their base and what freshness applied there is made again. The view's state stays, because where the document check stands and what it asks about exist nowhere else ([ADR-1146](../../decisions/knowledge/maintenance/cycle-observation/1146-settle-a-write-that-stopped-in-the-knowledge-view-and-keep-the-views-state.md)). Once the repository is back at `repository` authority, restore and the next worker turn remove the view.

A document proposal is one `document_proposal` item per document and base, `{path, baseHash, contentHash, checkoutDigest, kinds}`. Its base and proposed bytes are in the store's CAS and travel with an export.

- `baseHash` is the document's committed bytes, never a working tree. The proposal is pending in a checkout while that checkout's committed bytes are its base.
- Later changes to the same base accumulate in the same proposal. Freshness runs in the view, so it assesses and edits the committed bytes with every pending proposal applied. Its hunks are therefore made on the proposal's content, and canonicalization builds on freshness's change in the same way.
- Rebuildable items take the last write received. So harvest writes a group only while the store still holds each proposal item exactly as the view's base applied it; the registration records those hashes. If another writer, such as another checkout's harvest on the same commit, changed one after the base was built, harvest skips the group. The view then moves to the new base, and convergence derives the change again on top of the other one.
- When the same checkout's base moves, harvest removes that checkout's earlier proposal for the path. Proposals from another checkout stay, because their bases differ.
- A split's parts are new files, so no commit moves their base. They stay while the source has the text the split gave it, or names one of them, and once a commit of any local or remote branch took such a text. When a commit wrote the source whole again instead, the view's base leaves them out, and the sync withdraws the whole split: the source's proposal and the parts, as far as this checkout proposed them ([ADR-1103](../../decisions/knowledge/semantics/normalization/1103-let-go-of-a-splits-parts-once-its-source-is-written-whole-again.md)).
- The commit gate and `Stop` offer a pending proposal as a three-way merge of base, staged bytes, and proposal, and record `offered`, `applied` with its commit, and `declined`. Only pending proposals age into `knowledge_proposal_aged` ([delivery](knowledge-store/delivery.md#proposals-for-repository-documents)). A proposal a commit applied by hand, whose committed bytes equal its content, is settled as `applied` and removed. A proposal is pending, and settled, on the base branch, and offered when its pull request touches the document, or to any agent session once it is pending 7 days or more. A pull request that applies a proposal keeps that path frozen with its new bytes' hash, or deletes its line; `lervo knowledge proposal apply` records the hash in the same change.

Intake plans an owner statement against the store's rules, not the files left in the checkout until its cleanup pull request merges. A rule that is not active reads as absent there, so restating it, or returning to its earlier wording, reactivates it with its event instead of reading as already covered. The rule's state and the version that set its profile, such as `dormant@12`, name the plan and so the candidate and its write request. A statement in the same words and from the same sources as an earlier one is therefore a new request once the rule has changed state since, each time it goes dormant, while a retry of the same candidate stays `already_applied`.

A write is decided on the newest version and recorded under the store's write lock, so two processes never publish the same version number and neither write is lost.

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
