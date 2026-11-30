# ADR-0687: Keep Lervo knowledge in the Lervo store, not the repository

Status: `proposed`
Decision date: 2026-11-30
Changes: [AGENTS.md invariant 4](../../../../AGENTS.md#invariants) (what is canonical and where it lives)
Supersedes on migration: [ADR-0610](../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0603](../maintenance/0603-derive-knowledge-publication-from-repository-policy-and-judge-it-by-content.md), [ADR-0686](../maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), [ADR-0684](../documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md) (effects as commits, the publication pull request and its holds, the rule folder bound)
Amends: [repository knowledge exchange](../../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange) (a clean clone reproduces tracked knowledge without a Hub)
Applies: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (cross-check, reversible effect, notice), [ADR-0007](../../execution/providers/0007-provider-neutral-context-delivery.md) (provider-neutral context delivery)

## Context

Lervo keeps the knowledge it produces in the repository it serves. Owner rules are files under `docs/instructions/generated/`. The catalog, normalization records, and source lineage are files under `.lervo/knowledge/`. A change reaches another host or another worktree only as a Git commit, and on a team branch only after the `lervo/knowledge-outputs` pull request merges and the branch catches up.

That design costs three things, measured on 2026-11-30 (see [Baseline and verification](#baseline-and-verification)):

- **Delivery.** Owner rules reach a turn as one block cut at a byte bound. In the lervo repository 15.8% of rule deliveries were prepared, and no turn received every rule. Injection and use were never observed.
- **Lag.** On 2026-11-29 an accepted owner rule took a median 6h07m to reach `main`. Until then, agents on other branches never saw it.
- **Repository post-processing.** Every Lervo effect is a commit, a publication pull request, and a merge that has to wait for releases (ADR-0686). On 2026-11-29 one such merge landed during a release freeze.

On 2026-11-30 the owner decided that Lervo knowledge leaves the repository.

## Decision

### What moves and what stays

Lervo knowledge moves to the Lervo store. Human-authored product documents and the files a provider discovers by repository path stay in the repository.

Moves to the store:

- Owner rules, applied, retired, or parked (`docs/instructions/generated/rule_*.md`).
- The knowledge catalog (`.lervo/knowledge/concepts/`).
- Normalization and canonicalization results (`.lervo/knowledge/document-normalizations/`).
- Claims, relations, citations, and source lineage (`.lervo/knowledge/source-lineage/`, `.lervo/state/knowledge/`).
- Portable skills learned from practice, which the resident commits to `.agents/skills/` today. They are delivered like rules.
- OKF data: nothing to move, because [ADR-0560](../../foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed it.

Stays in the repository:

- ADRs, specifications, architecture, roadmaps, and product documents under `docs/`.
- Provider entrypoints and bridges that a provider finds by path: `AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `.codex/hooks.json`, `.lervo/generated/terminal-hooks/`, `.lervo/knowledge/instruction-bridges/`.
- Skills people wrote under `.agents/skills/` or `.claude/skills/`, untouched.
- Repository policy: `.lervo/knowledge/policy.yaml`, `.lervo/knowledge/document-layout.yaml`, `.lervo/project.yaml`.

Any other item moves if Lervo generated it and no person reviewed it as a product document, and stays if a person or a provider needs it at a repository path. Policy stays because `pnpm docs:check` and CI read it without a store.

### AGENTS.md invariant 4

The lervo cleanup pull request (see [Migration](#migration)) replaces invariant 4 with this text, in the same commit that removes the generated files, so the invariant is never false on `main`:

> 4. Human-authored Markdown, repository state, skill definitions, verification results, and execution events are canonical in the repository. Lervo knowledge (owner rules, the knowledge catalog, normalization and canonicalization results, claims, relations, and citations) is canonical in the Lervo store, versioned by a single writer. Graphs, search indexes, and embeddings are rebuildable projections.

The same commit replaces the bootstrap line "Follow every applied rule under `docs/instructions/generated/`" with "Follow every owner rule Lervo delivers; read the current set with `lervo knowledge rules`."

### One writer per project, and a version on every write

Each project has exactly one knowledge writer:

- **Standalone, no Hub connected:** the host's local store. Every worktree and checkout of the project on that host reads it.
- **Hub connected:** the Hub. Each host keeps a read-only replica and knows its version.
- **Hub connected but unreachable:** nobody. Replicas stay read-only at their last version and writes are held (see [Hub unreachable](#hub-unreachable)).

The local store is host-scoped, under the Lervo home and keyed by project ID, built on the existing SQLite event store and CAS adapters. It is not a checkout's `.lervo/data`, because two checkouts of one project on one host must read the same version.

Every accepted write produces a new version: a monotonically increasing integer per project and the SHA-256 digest of the version manifest. The manifest lists every item ID with its content hash. A version is immutable. The writer serializes writes; a write request names the version it was based on. Requests that touch different items apply in arrival order. When two requests change the same item, both apply in capture order and the later one wins; both versions remain in history.

When a standalone project connects to a Hub for the first time, the Hub imports the local history and becomes the writer. If the Hub already holds a different history, it merges by item ID and records `knowledge.store.merged`:

- **Rebuildable items** (catalog, normalization and canonicalization results, claims, relations, citations): the later capture wins, and the owner is told after the fact (ADR-0561).
- **Owner rules and corrections** changed differently on both sides: never merged silently. Both texts stay in the store and are delivered to agents marked as conflicting, and attention shows a `knowledge_store_conflict` item until the owner picks one in conversation. Work continues meanwhile; the owner's words are never dropped.

Intake, canonicalization, normalization, freshness, and practice learning still run where they run today. They stop writing files and commits. Each one sends a write request to the writer.

### No repository post-processing

The knowledge publication pull request (`lervo/knowledge-outputs`), its merge, its release holds (ADR-0686), the base catch-up, and the "docs: apply an owner rule" commits are removed. Nothing Lervo produces is written back to the repository.

Freshness and normalization results about human documents (ADRs, specifications) are proposals about repository bytes. They are stored as store items and offered to the next working agent whose turn touches that document, which applies them in its own reviewed pull request like any other change. Lervo itself never edits `docs/`.

### Delivery carries the version

Every delivery to an agent names the version: `Lervo knowledge v<n> (sha256:<digest>)`.

- **Session start.** The agent receives every applicable owner rule in full, up to 16 KiB. Each rule omitted for space is named by ID and title, never silently dropped, and the agent can read it with `lervo knowledge rules show <rule-id>`.
- **Next tool call after a change.** When the store version is newer than the version the session last acknowledged, the next mid-turn hook injects only the change: added, changed, and removed rule text, and the old text of a changed rule. It also lists what in the current turn may be affected: the paths the turn has already written or staged that fall in a changed rule's scope, and every changed rule without a path scope. That list is a candidate list, not a finding.
- **Acknowledgement.** The agent acknowledges with `lervo knowledge ack --version <n>`, naming the rule IDs it applied. Until it does, consequential actions are held.
- **Consequential-action gate.** Before a commit, push, pull request merge, or assignment or lease claim, the gate compares the session's acknowledged version with the latest store version. If it is older, the action is refused with the pending change attached, and the refusal is an event. The gate holds; it never cancels the turn.

Mid-turn delivery is an adapter capability, `knowledgeChangeDelivery: next_tool_call | consequential_action_only`. Claude declares `next_tool_call` through `PreToolUse`. A provider without a mid-turn hook declares `consequential_action_only` and receives the change at the gate instead. Core decides what to deliver and what to hold; adapters only map hook events, so core stays provider-neutral.

Agents read knowledge through the CLI (`lervo knowledge rules`, `lervo knowledge rules show`, `lervo knowledge query`), never through a store path, because a provider session may read only its working tree.

### Hub unreachable

When the Hub is connected but unreachable:

- Knowledge is read-only. Agents keep the last version delivered to them, and every delivery says `Hub unreachable since <time>; version v<n> may be behind`.
- A new owner rule found by intake is held in the host's write outbox with its capture time and recorded as `knowledge.write.held` (reason `hub_unreachable`). The owner is told the rule is held, not lost. When the Hub returns, held writes are sent in capture order and become versions.
- The consequential-action gate cannot know the latest version. It allows the action against the last replicated version and records `version_unverified` in the action's evidence. Invariant 10 forbids waiting on an owner approval, and the replica is the best evidence available.

### A fresh clone and a fresh host

A fresh clone on a host that already has the project's store or replica reads that store. A fresh host without a Hub starts with an empty store, and structural knowledge rebuilds from the repository's documents. The ADE, the CLI, and the session-start delivery say so plainly: "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host." `lervo knowledge store export` and `import` move a store between hosts without a Hub. Invariant 1 still holds: local execution never needs the Hub. The exchange specification's clean-clone sentence narrows to structural projections.

### Repository checks and old records

Checks that read moved folders fail when the folder is missing in repository mode, and in store mode fail when a moved item reappears, so no check passes by checking nothing (Orin's B1 and B2). `knowledge.authority: store` in `.lervo/knowledge/policy.yaml` tells the CLI, CI, and a fresh clone which mode the repository is in. Prettier's skip list for normalized documents moves to `.prettierignore` without changing a document byte. Old events that name a rule by repository path resolve through an alias table to the store item. [The knowledge store contract](../../../specifications/knowledge/knowledge-store.md#repository-checks) lists each check.

### Events

Nine events make every write, hold, delivery, acknowledgement, held action, conflict, and dropped intake turn countable: `knowledge.version.published`, `knowledge.write.held`, `knowledge.write.failed`, `knowledge.delivery.recorded`, `knowledge.delivery.acknowledged`, `knowledge.action.held`, `knowledge.intake.turn.dropped`, `knowledge.store.merged`, and `knowledge.store.conflict.resolved`. [The knowledge store contract](../../../specifications/knowledge/knowledge-store.md#events) defines each one's required fields, privacy handling, and failure meaning. Events carry IDs and hashes only; rule text stays in CAS.

`injected` is recorded only when the adapter observes that the provider accepted the hook output. `used` is recorded only when an acknowledgement or an action rationale names the rule ID; otherwise it stays `unknown`. Invariant 3 is unchanged: an acknowledgement proves the agent saw the change, not that a rule shaped the work.

## Migration

`lervo upgrade` gains a knowledge-store step, run per registered repository in this order: lervo, axli, argo, plen, flemo, digimon, shiflo. Each repository goes through plan, apply, verify, and one cleanup pull request. The plan is read only and lists only items with a Lervo ownership record, so user-owned content is never in it; Sena shows it in the main room before apply. Apply writes a byte-exact backup, imports each item and its Git history as store history, and is idempotent. Until the cleanup pull request merges, readers prefer the store and fall back to repository files; writers already write only to the store. Links from repository documents to moved items are rewritten only in that reviewed pull request, never by a background writer, so invariant 5 holds. [The knowledge store contract](../../../specifications/knowledge/knowledge-store.md#migration) defines each phase.

## Rollback

`lervo knowledge store restore --plan <planId>` restores every backed-up file byte for byte and returns the repository to repository mode. Inside the store, history is never rewritten: restoring an old version writes it again as a new version. [The knowledge store contract](../../../specifications/knowledge/knowledge-store.md#rollback) defines both.

## Limits

- A turn that started before a change finishes its current thinking on the old rules. It is told and corrected at its next tool call, and it cannot commit, push, merge, or claim until it acknowledges.
- A provider without a mid-turn hook learns of a change only at its next consequential action or its next prompt.
- A turn that makes no tool call and no consequential action until it ends sees the change only on its next prompt.
- While the Hub is unreachable, agents may act on a version that is behind. The evidence records `version_unverified`.
- `injected` depends on what the adapter can observe. A direct terminal session stays `unmanaged` (invariant 6) except for what its hooks report.

## Baseline and verification

[The knowledge store baseline](../../../evidence/quality/knowledge-store-baseline.md) records the numbers measured on 2026-11-30 before any change: 15.8% of owner rule deliveries prepared in lervo and 6.6% in axli, no turn with every rule, no injected or used observation, the intake queue full at 32 of 32, a 6h07m median from accepted rule to `main`, 128 stale and 1,448 unevaluated documents, and three gaps that could not be counted at all.

The migration is complete for a repository when five checks pass there, defined in the same document: change-to-delivery time for every working agent, hit rate per turn by `selected`, `loaded`, `injected`, and `used` with omitted rules named, the same version across branches and worktrees, behavior with the Hub or network down, and Orin's 2026-11-30 03:43Z regression list re-checked item by item.

## Implementation order

Five pull requests, each reviewed by Orin with CLI release intent: the store and its events, delivery (with Juno), the Hub writer, writers redirected and publication removed, and the `lervo upgrade` migration step. Then the release (Sena) and one cleanup pull request per repository, lervo first. [The knowledge store contract](../../../specifications/knowledge/knowledge-store.md#implementation-order) lists what each contains and the documents each one updates.

## Consequences

- Owner rules reach working agents at their next tool call instead of after a merge to `main`.
- The repository no longer receives Lervo commits or publication pull requests. Release freezes no longer have to hold Lervo.
- A repository read on GitHub no longer shows owner rules. They are read through Lervo.
- A host without a Hub and without a store has no owner rules until the owner states them again or the host connects to a Hub.
