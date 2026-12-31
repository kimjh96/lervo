# ADR-0687: Keep Lervo knowledge in the Lervo store, not the repository

Status: `accepted`
Decision date: 2026-11-30
Amended by: [ADR-0694](../../coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) (no Hub)
Amended by: [ADR-1144](../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md)
Changes: [AGENTS.md invariant 4](../../../../AGENTS.md#invariants) (what is canonical and where it lives)
Supersedes on migration: [ADR-0610](../maintenance/0610-write-lervo-effects-only-on-the-base-branch-as-commits.md), [ADR-0603](../maintenance/0603-derive-knowledge-publication-from-repository-policy-and-judge-it-by-content.md), [ADR-0686](../maintenance/publication/0686-hold-knowledge-publication-merges-while-a-cli-release-is-in-flight.md), [ADR-0684](../documents/capture/0684-bound-the-owner-rule-folder-by-what-context-delivers.md) (effects as commits, the publication pull request and its holds, the rule folder bound)
Amends: [repository knowledge exchange](../../../specs/repository-knowledge-compilation/validation-and-exchange.md#exchange) (a clean clone reproduces tracked knowledge without a Hub)
Amended by: [ADR-0704](../../operations/services/continuous-integration/0704-check-a-push-on-the-host-first-integrate-on-github-main-and-run-the-full-suite-once-per-tree.md), [ADR-0708](0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md), [ADR-0719](0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md), [ADR-0935](move/0935-keep-a-projects-knowledge-in-the-store-from-its-start.md)
Amended by: [ADR-0900](delivery-evidence/0900-settle-every-delivery-that-waits-to-be-observed.md), [ADR-0855](0855-finish-a-check-that-missed-its-deadline-and-record-why-it-missed.md) (an AI session Lervo cannot identify is refused), [ADR-0702](../documents/capture/0702-capture-an-owner-record-as-one-exchange-and-keep-feature-choices-out-of-rules.md) (one work's choice is `none`; a decision is a rule), [ADR-0726](0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md)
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

The same commit updates every AGENTS.md line that names a moved path or command; [the migration contract](../../../specifications/knowledge/knowledge-store/rollout.md#documents-to-update) lists them.

### One writer per store, a version on every write

- **No Hub:** the host's store writes. It lives in the user-state directory, keyed by project ID, so every checkout and worktree of the project on that host reads one store.
- **Hub connected:** only the Hub writes. Each host keeps a read-only replica.
- **Two hosts, no Hub:** each host is its own writer with its own history. The histories merge when the hosts join a Hub or one imports the other's export.

Every accepted write is a new immutable version: a per-store integer and a manifest digest. A write request names its `baseVersion` and the host's own earlier requests not yet replicated back, so an owner's second correction never conflicts with the first. When an item's hash at the current version differs from its hash at that base and that chain, the request conflicts. A conflicting rebuildable item is applied in the order the writer receives requests. A Lervo-derived write, such as canonicalization, never overrides or conflicts with an owner statement; it is derived again from the new text. Conflicts are owner against owner only. The later owner statement, in the writer's receipt order, is in effect at once; the earlier text stays in history and the owner is told after the fact, with the undo (owner, 2026-11-30). Wall-clock capture time orders nothing. [The store contract](../../../specifications/knowledge/knowledge-store.md#writes-and-conflicts) applies the same rule to merges at Hub join and to imports.

### No repository post-processing

The knowledge publication pull request, its merge and release holds, base catch-up, and "docs: apply an owner rule" commits are removed. Lervo writes nothing back to the repository.

Freshness and normalization results about repository documents are stored as proposals. The next pull request that touches a document applies its proposal: when an agent's staged change includes the document, the commit gate or Stop offers the proposal, and the agent applies it as a separate commit. A proposal left unapplied for 7 days raises `knowledge_proposal_aged` attention, and verification check 5 measures freshness throughput. Lervo never writes repository bytes on its own, so it opens no pull request to fix documents. The owner delegated this decision to the product owner, who made it on 2026-11-30.

### Delivery carries the version

Every delivery names `Lervo knowledge v<n> (sha256:<digest>)`.

- **Where needed, once:** the owner decided on 2026-11-30 that knowledge is never pushed in bulk. Session start carries only the version and the `required` rules without a narrower scope. On the first read of a path, and before a commit, push, merge, or claim, the pre-tool hook delivers the rules and memories that scope selects, by relevance, within a small budget, and once per session unless their text changed or the provider compacted the context. Where no read precedes an action, its rules come as a one-time deny reason.
- **Next tool call after a change:** where the session's pre-tool hook has been observed, the next `PreToolUse` delivers only the change that concerns the session. That tool already ran on the old rules.
- **Consequential actions:** commit, push, merge, and claim are refused with the change as the reason until the session runs `lervo knowledge ack --version <n>`. An acknowledgement covers a rule-set digest, the hash of the applicable owner rules' text, so a version that changes only rebuildable items holds nothing. Refusal uses a deny decision, never context injection. [The delivery contract](../../../specifications/knowledge/knowledge-store/delivery.md#enforcement-points) names the enforcement point for each action and provider, including Lervo's Git hooks, which skip a user's hook (`rule_9e8793dd`). A commit with no agent session is allowed and recorded, and every hook fails open after a bounded timeout, so the gate never blocks a person or a broken install. A pair without an enforcement point is listed under Limits.

Core decides what to deliver and hold. Adapters declare `contextCharacterLimit`, and each session gets `knowledgeChangeDelivery: next_tool_call` only after Lervo observes its pre-tool hook run. Adapters map hook events, so core stays provider-neutral. Agents read knowledge only through the CLI and hooks, because a provider session may read only its working tree.

### Hub unreachable

The Hub is unreachable when the replica's last Hub heartbeat is more than 45 seconds old (three 15-second intervals). Then:

- The current turn runs to completion against the read-only versioned copy. Every delivery says the Hub is unreachable and names the version.
- New owner rules and messages are held and delivered after reconnect, by the same change delivery at the next tool call as any rule change. This includes the host where the owner stated the rule. The owner is told the rule is held, not lost.
- The gate never waits for the Hub. It still compares the session's acknowledgement with the replica's last rule-set digest, which it reads locally, and holds a session that has not acknowledged it. Only whether the Hub has something newer is unknown, recorded as `versionVerification: unverified`. A hold that waited for the Hub's evidence, which may never arrive, would become an indefinite admission gate.

The owner delegated this decision to the product owner, who made it on 2026-11-30.

### A fresh host

A host with the project's store or replica reads it. A host without either starts empty, and the ADE, the CLI, and session start say: "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host." `lervo knowledge store export` and `import` move a store without a Hub. Invariant 1 holds. The exchange specification's clean-clone sentence narrows to structural projections.

### Migration window

Each repository has an authority in the store, `repository` or `store`, and that store-side value decides what readers and writers use. Until migration applies for a repository, every writer keeps writing that repository as today and readers read the repository. Apply first imports what is not yet on the base branch, such as an open publication pull request and pending rule candidates, then sets `store` and opens the cleanup pull request. From then on writers write only the store, readers read only the store, and deliveries say the repository's rule files are stale until the cleanup pull request merges. No repository's rules disappear while others migrate.

### Events

Seventeen events cover writes, conflicts, rule lifecycle and its notices, delivery, observed injection, acknowledgement, action checks, document proposals, dropped intake turns, and migration. [The events contract](../../../specifications/knowledge/knowledge-store/events.md) gives fields, privacy, and failure meaning. `injected` is recorded only from adapter evidence that the provider took the text into the model's context; otherwise it is `unknown`. `used` is recorded only when an acknowledgement or action rationale names the rule. Imported Git history keeps commit SHA and time and an identity hash, never an author name or email.

### Rule lifecycle

Almost every owner statement becomes a rule today. axli holds 64, the most that context delivers, and duplicates bury the rules that matter. On 2026-11-30 one rule deleted three unrelated ones without notice (issue #830). Rules therefore have a lifecycle:

- Capture sorts each statement as a standing rule, a task instruction (a completion criterion of its plan item), or a decision (a decision record). It merges a statement that repeats an active rule into that rule.
- Each rule has a weight (`required`, enforced; `normal`, delivered before a matching action; `reference`, on request) and a scope of paths, roles, phases, and actions.
- Each rule records how often it was delivered, used, and broken. A rule goes dormant when its scope stops matching; dormancy for disuse waits for a citation measure.
- A rule is `active`, `dormant`, `superseded`, or `retired`. No state deletes its text.
- Lervo decides sorting, weight, merging, dormancy, superseding, and retiring on evidence, makes each reversible, and tells the owner after the fact (owner, 2026-11-30). Nothing waits for the owner.
- Agent memory keeps results, decisions, and owner feedback, each once.

[The rule lifecycle contract](../../../specifications/knowledge/knowledge-store/rule-lifecycle.md) defines each state's fields, transitions, and what the owner sees. It also covers imports from other repositories and provider memory, and six findings from the 2026-11-30 review of what agents know.

## Migration and rollback

`lervo upgrade` runs plan, apply, verify, and one cleanup pull request per repository, in order: lervo, axli, argo, plen, flemo, digimon, shiflo. Sena posts each plan in the main room, applies, and reports after. Apply writes a byte-exact backup and is idempotent. `lervo knowledge store restore --plan <planId>` restores the files and returns the repository to `repository` authority. Store history is never rewritten. [The migration contract](../../../specifications/knowledge/knowledge-store/migration.md) defines each phase, the Prettier frozen list, repository checks, and B1 to B5.

## Limits

- A turn that started before a change finishes its current thinking, and its current tool call, on the old rules. This applies to Claude and Codex alike. It learns of the change at its next tool call and cannot commit, push, merge, or claim through an enforced path until it acknowledges.
- A session without an observed pre-tool hook, such as every managed Codex session, learns of a change only at an enforced action or its next prompt.
- `gh pr merge` from a Codex terminal without a trusted hook path, `git commit --no-verify`, and a checkout whose hooks Lervo does not own run on a possibly stale version.
- While the Hub is unreachable, an owner rule stated on any host, that host included, reaches no agent until reconnect.
- A commit by a person, or by an agent session Lervo cannot identify, is recorded but not held. A gate whose Lervo call times out lets the action run.
- `injected` is as good as the adapter's evidence. A direct terminal session stays `unmanaged` (invariant 6) except for what its hooks report.

## Verification

The move is complete for a repository when six checks pass there, including Codex sessions: change-to-delivery time with hook latency, hit rate per turn with omitted rules named, the same version across branches and worktrees, behavior with the Hub down, freshness throughput, and Orin's regression list item by item. [The baseline](../../../evidence/quality/knowledge-store-baseline.md#verification) defines them.

## Implementation order

Five pull requests, each reviewed by Orin with CLI release intent: the store and events; delivery and enforcement (with Juno); writers made authority-aware; the `lervo upgrade` migration step; and publication code removed after all seven repositories migrate. Then Sena runs the migration and the cleanup pull requests. The rule lifecycle follows in four steps, each its own pull request with Orin's review and CLI release intent:

1. Rule delivery by scope and weight.
2. Enforcement of `required` rules.
3. The lifecycle states, measurement, and consolidation.
4. Agent memory: the six review findings.

[The migration contract](../../../specifications/knowledge/knowledge-store/rollout.md#implementation-order) lists each one's contents.

## Consequences

- Owner rules reach working agents at their next tool call or enforced action instead of after a merge to `main`.
- The repository no longer receives Lervo commits or publication pull requests.
- Owner rules and learned skills are no longer readable on GitHub; agents read them through Lervo, and providers lose native lazy discovery of learned skills.
- A host without a Hub and without a store has no owner rules until it imports a store or connects to a Hub.
- The owner sees fewer, weightier rules. A rule leaves delivery only by going dormant, being superseded, or being retired. Each of those leaves a record, and each can be undone without retyping the rule.
- A statement the owner meant as a rule but that capture sorts as a task instruction or decision is not delivered as a rule; the notice shows how it was sorted, and the owner corrects it by saying so.
- A write with no earlier read costs one denied tool call per scope per session.
