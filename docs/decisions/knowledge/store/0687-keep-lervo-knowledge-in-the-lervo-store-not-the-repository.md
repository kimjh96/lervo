# ADR-0687: Keep Lervo knowledge in the Lervo store, not the repository

Status: `proposed`
Decision date: 2026-11-30
Changes: [AGENTS.md invariant 4](../../../../AGENTS.md#invariants) (what is canonical and where it lives)
Supersedes on migration: [ADR-0610](../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0603](../maintenance/0603-derive-knowledge-publication-from-repository-policy-and-judge-it-by-content.md), [ADR-0686](../maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), [ADR-0684](../documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md) (effects as commits, the publication pull request and its holds, the rule folder bound)
Amends: [repository knowledge exchange](../../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange) (a clean clone reproduces tracked knowledge without a Hub)
Applies: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice), [ADR-0007](../../execution/providers/0007-provider-neutral-context-delivery.md) (provider-neutral context delivery)

## Context

Lervo keeps the knowledge it produces in the repository it serves. Owner rules are files under `docs/instructions/generated/`; the catalog, normalization records, and source lineage are under `.lervo/knowledge/`. A change reaches another host or worktree only as a Git commit, and a team branch only after the `lervo/knowledge-outputs` pull request merges and the branch catches up.

[The 2026-11-30 baseline](../../../evidence/quality/knowledge-store-baseline.md) shows the cost. In lervo 15.8% of owner rule deliveries were prepared, no turn received every rule, and injection and use were never observed. An accepted rule took a median 6h07m to reach `main`. Every Lervo effect was a commit and a publication pull request, and one merged during a release freeze.

On 2026-11-30 the owner decided that Lervo knowledge leaves the repository.

## Decision

### What moves and what stays

Owner rules, learned skills, the knowledge catalog, normalization and canonicalization results, claims, relations, citations, and the owner-accepted lifecycle baseline move to the Lervo store. Reviewed repository documents, provider entrypoints and bridges, skills people wrote, verification definitions, roles, environment manifests, search plan bundles, deliberation and research policy, and repository policy stay. OKF data was removed by [ADR-0560](../../foundation/0560-remove-unused-subsystems-to-harden-the-core.md). [The migration contract](../../../specifications/knowledge/knowledge-store/migration.md#inventory) gives every tracked `.lervo/**` root and `docs/knowledge/` its decision.

A learned skill moves only where a host's ownership record proves Lervo generated it. A skill without that record stays in the repository as user-owned.

### AGENTS.md invariant 4

The lervo cleanup pull request replaces invariant 4 in the same commit that removes the moved files, so the invariant is never false on `main`:

> 4. Reviewed repository documents, repository state, skill definitions kept in the repository, verification definitions and results, and execution events are canonical in the repository. Lervo knowledge (owner rules, learned skills, the knowledge catalog, normalization and canonicalization results, claims, relations, and citations) is canonical in the Lervo store, where one writer versions it. Graphs, search indexes, and embeddings are rebuildable projections.

The same commit updates every AGENTS.md line that names a moved path or command; [the migration contract](../../../specifications/knowledge/knowledge-store/migration.md#documents-to-update) lists them.

### One writer per store, a version on every write

- **No Hub:** the host's local store writes. All checkouts and worktrees of the project on that host read it. The store is host-scoped under the Lervo home, not a checkout's `.lervo/data`.
- **Hub connected:** only the Hub writes. Each host keeps a read-only replica.
- **Two hosts, no Hub:** each host is its own writer with its own history. The histories merge when the hosts join a Hub or one imports the other's export.

Every accepted write is a new immutable version: a per-store integer and a manifest digest. A write request names its `baseVersion`. When the item's hash at the current version differs from its hash at `baseVersion`, the request conflicts. A conflicting rebuildable item is applied in the order the writer receives requests. A conflicting owner rule or correction is never applied silently: the published text stays in effect, the other text is delivered as "pending owner choice, not in effect," and attention shows `knowledge_store_conflict` until the owner picks one in conversation. Wall-clock capture time orders nothing. [The store contract](../../../specifications/knowledge/knowledge-store.md#writes-and-conflicts) applies the same rule to merges at Hub join and to imports.

### No repository post-processing

The knowledge publication pull request, its merge and release holds, base catch-up, and "docs: apply an owner rule" commits are removed. Lervo writes nothing back to the repository.

Freshness and normalization results about repository documents are stored as proposals. When an agent's staged change includes such a document, the commit gate or Stop offers the proposal, and the agent applies it as a separate commit in the same pull request. Proposals older than 7 days surface as `knowledge_proposal_aged` attention, and verification check 5 measures freshness throughput. Lervo-origin pull requests to fix documents would be repository post-processing, which the owner ruled out.

### Delivery carries the version

Every delivery names `Lervo knowledge v<n> (sha256:<digest>)`.

- **Session start:** every applicable owner rule in full and an index of learned skills (name and description), within the adapter's `contextCharacterLimit`. For Claude that is 9,000 characters, under Claude Code's 10,000-character hook output cap, so nothing spills to a file preview. Every rule that does not fit is named. `lervo knowledge rules show` and `lervo knowledge skills show` read the rest.
- **Next tool call after a change:** where the adapter supports it, the next `PreToolUse` delivers only the change and the turn's possibly affected paths. That context reaches the model with the result of the tool that triggered it, so that tool already ran on the old rules.
- **Consequential actions:** commit, push, merge, and claim are refused with the change as the reason until the session runs `lervo knowledge ack --version <n>`. Refusal uses a deny decision, never context injection. [The delivery contract](../../../specifications/knowledge/knowledge-store/delivery.md#enforcement-points) names the enforcement point for each action and provider, including Lervo-installed Git hooks that chain existing ones. A pair without one is listed under Limits.

Core decides what to deliver and hold. Adapters declare `contextCharacterLimit` and `knowledgeChangeDelivery` and map hook events, so core stays provider-neutral. Agents read knowledge only through the CLI and hooks, because a provider session may read only its working tree.

### Hub unreachable

The Hub is unreachable when the replica's last Hub heartbeat is older than three heartbeat intervals. Then the replica is read-only. A new owner rule becomes a provisional local version `v<n>+local.<k>`, delivered at once on that host marked provisional, and that host's gate compares against it. When the Hub returns, each provisional write goes to the Hub with its `baseVersion` under the normal conflict rule. Other hosts see it only then.

The gate never waits for the Hub. It allows the action and records `versionVerification: unverified` or `provisional`. A hold that waits for evidence that may never arrive would become an indefinite admission gate.

### A fresh host

A host with the project's store or replica reads it. A host without either starts empty, and the ADE, the CLI, and session start say: "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host." `lervo knowledge store export` and `import` move a store without a Hub. Invariant 1 holds. The exchange specification's clean-clone sentence narrows to structural projections.

### Migration window

Each repository has an authority in the store, `repository` or `store`. Until migration applies for a repository, every writer keeps writing that repository as today and readers read the repository. Apply sets `store`; from then on writers write only the store and readers read only the store. No repository's rules disappear while others migrate.

### Events

Twelve events cover writes, conflicts, delivery, observed injection, acknowledgement, action checks, dropped intake turns, and migration. [The events contract](../../../specifications/knowledge/knowledge-store/events.md) gives fields, privacy, and failure meaning. `injected` is recorded only from adapter evidence that the provider took the text into the model's context; otherwise it is `unknown`. `used` is recorded only when an acknowledgement or action rationale names the rule. Imported Git history keeps commit SHA and time and an identity hash, never an author name or email.

## Migration and rollback

`lervo upgrade` runs plan, apply, verify, and one cleanup pull request per repository, in order: lervo, axli, argo, plen, flemo, digimon, shiflo. Sena posts each plan in the main room, applies, and reports after. Apply writes a byte-exact backup and is idempotent. `lervo knowledge store restore --plan <planId>` restores the files and returns the repository to `repository` authority. Store history is never rewritten. [The migration contract](../../../specifications/knowledge/knowledge-store/migration.md) defines each phase, the Prettier frozen list, repository checks, and B1 to B5.

## Limits

- A turn that started before a change finishes its current thinking, and its current tool call, on the old rules. It learns of the change at its next tool call and cannot commit, push, merge, or claim through an enforced path until it acknowledges.
- A provider without a mid-turn hook learns of a change only at an enforced action or its next prompt.
- `gh pr merge` from a Codex session, `git commit --no-verify`, and a checkout whose `core.hooksPath` Lervo does not own run on a possibly stale version.
- Other hosts do not see a provisional rule until the Hub returns.
- `injected` is as good as the adapter's evidence. A direct terminal session stays `unmanaged` (invariant 6) except for what its hooks report.

## Verification

The move is complete for a repository when six checks pass there, including Codex sessions: change-to-delivery time with hook latency, hit rate per turn with omitted rules named, the same version across branches and worktrees, behavior with the Hub down, freshness throughput, and Orin's regression list item by item. [The baseline](../../../evidence/quality/knowledge-store-baseline.md#verification) defines them.

## Implementation order

Six pull requests, each reviewed by Orin with CLI release intent: the store and events; delivery and enforcement (with Juno); the Hub writer and provisional versions; writers made authority-aware; the `lervo upgrade` migration step; and publication code removed after all seven repositories migrate. Then the release (Sena) and the cleanup pull requests. [The migration contract](../../../specifications/knowledge/knowledge-store/migration.md#implementation-order) lists each one's contents.

## Consequences

- Owner rules reach working agents at their next tool call or enforced action instead of after a merge to `main`.
- The repository no longer receives Lervo commits or publication pull requests.
- Owner rules and learned skills are no longer readable on GitHub; agents read them through Lervo, and providers lose native lazy discovery of learned skills.
- A host without a Hub and without a store has no owner rules until it imports a store or connects to a Hub.
