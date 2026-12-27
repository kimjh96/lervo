# Events, boundaries, and verification

## Coordination

One scheduler per repository instance grants local leases. Nothing coordinates two hosts: [ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, and its `hub_coordinated` mode went with it.

## Events, privacy, and claims

Canonical local events are defined in [execution events and privacy](../events-and-privacy.md). Payloads are allowlisted. Owner-only state retains local paths and branches; public status exposes only bounded reason codes and counts.

`agent.workspace.checkpointed` records workspace and assignment IDs, exact revisions and generations, writer-session ID, head and tree hashes, changed-path-set digest and count, clean flag, event ID, and time. It excludes paths, source bytes, prompts, provider output, commands, and errors. It proves only that worker Stop validated and checkpointed the exact writer, lease, workspace revision, and scoped path set. Failure to record it durably blocks worker completion without advancing workspace state.

| Claim | Evidence boundary |
| --- | --- |
| provisioned | A matching checkout was observed |
| active | The local lease authorized that generation at transition time |
| checkpointed | Exact writer, lease, revision, and scoped paths were validated |
| sealed | An immutable verified integration candidate exists |
| integrated | Exact source heads entered the verified target |
| cleanup eligible | Current predicates passed inspection |
| removed | Registered checkout and Git metadata were absent after non-force removal |

Claims do not prove provider understanding, semantic correctness, deployment, branch deletion, remote publication, or absence of unmanaged processes beyond adapter evidence.

## Responsibility boundaries

- `@lervo/agent-workforce`: pure assignment, lease, workspace-transition, integration-order, and cleanup-eligibility decisions; no Git, Orca, filesystem, or provider calls.
- `@lervo/project-storage`: common-directory discovery, owner-only storage, migration, locks, transactions, and recovery journals; no lifecycle eligibility decisions.
- `@lervo/orchestrator`: workforce, host-port, verification, event, and rollback composition; no adapter policy reimplementation.
- `@lervo/schemas` and `@lervo/event-contract`: additive contracts and redaction allowlists.
- CLI entrypoints: parsing, plan rendering, and exit codes; no Git or cleanup policy.
- Git and Orca: one host adapter each under the common contract; introduce Orca only with its first production caller.
- `@lervo/node-runtime`: local claims and separate health.

These boundaries keep the lifecycle provider-neutral and prevent CLI, Node, or Orca from becoming the source of assignment or cleanup policy.

## Required verification

- Shared Git and Orca host-adapter contract tests, including idempotent lost-response recovery.
- Sibling-worktree tests for one scheduler and concurrent disjoint leases.
- Shared-checkout and second-writer isolation tests without foreign workstream advancement.
- Seal tests for dirty, untracked, out-of-scope, stale-lease, failed-verification, and no-change cases.
- Deterministic integration ordering, dependencies, stale targets, collisions, conflict abort, rollback, and full verification.
- Cleanup protection, process liveness, symlinks, marker drift, stale plans, non-force removal, crash recovery, event rollback, and exact reachability.
- Workstream-divergence separation, event schema, documentation, migration, and knowledge-lint gates.
