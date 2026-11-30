# Lervo System Architecture

Status: `active`
As of: 2026-11-30

## System shape

```text
user or platform
  -> Lervo CLI / conversation boundary
  -> policy and capability evaluation
  -> context selection and exact delivery receipt
  -> managed provider adapter (Codex or Claude)
  -> repository change and verification
  -> local event store + CAS
  -> optional outbox -> Hub -> other authorized nodes (workers and devices under ADR-0688)
```

The local project is the execution authority. The Hub coordinates but cannot weaken project policy or replace repository source truth.

## Hub and workers

[ADR-0688](../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md) (accepted, not yet built) gives each organization one Hub on an always-on host. A Mac-only setup keeps the Mac as its own Hub, in its local store, so local execution still needs no Hub service. Once built, the Hub holds the canonical conversations, rooms, agents, knowledge (ADR-0687), claims, leases, and turn checkpoints. Workers are the hosts where agents work: this Mac, another Mac, Linux, WSL, or cloud. Lervo places each agent on a worker by itself and moves it only at a turn boundary, from the checkpoint every turn ends with. Devices, including a phone PWA, pair by QR with their own keys and reach the Hub over Tailscale, a direct connection to a cloud Hub, or the end-to-end encrypted Lervo relay. A per-session shim owns each provider process, so restarting or upgrading the session host leaves agents running. A conversation has no host. [The hosts contract](../specifications/coordination/hosts.md) defines placement, checkpoints, devices, states, and events. Direct provider terminals use a narrower native-hook path with separate evidence limits; see [managed execution](system/managed-execution.md).

## Major boundaries

- [Project, storage, workspaces, and capabilities](system/project-and-storage.md)
- [Managed execution and terminal evidence](system/managed-execution.md)
- [Agent organization and project teams](system/agent-organization.md)
- [Repository knowledge, document ownership, and search](system/knowledge-and-context.md)
- [Hub and node runtimes](system/hub-and-nodes.md), and [hosts](../specifications/coordination/hosts.md) for the planned Hub, workers, and devices
- [Product surfaces](../specifications/execution/product-surfaces.md): the Lervo ADE as the reference surface and its acceptance over the same application boundary.

## Data ownership and failure

[Data ownership and failure boundaries](data-ownership-and-failure.md) defines canonical ownership, sync defaults, and fail-closed recovery rules.

## Package direction

Contracts and schemas do not depend on provider adapters or applications. Domain packages depend on contracts; storage and provider packages implement ports; applications compose them. Next to the applications, `@lervo/repository-knowledge-runtime` is the shared composition seam for provider strategies: its background knowledge work picks a provider at run time, so it maps that provider to the adapter's no-capability JSON invocation strategy for the knowledge compiler. Only applications and that runtime may have production dependencies on the Claude and Codex provider adapters. `scripts/quality/check-package-boundaries.mjs` enforces this graph.

The schemas package compiles its validators during the build and exposes the same provider-neutral runtime validation facade. [ADR-0503](../decisions/execution/verification/0503-compile-schema-validators-at-build-time.md) defines generated artifact ownership and exact error compatibility; compiler and filesystem work stay outside runtime validation.

The application contract is a contract package, not an application implementation. The work controller may depend on provider-neutral contracts and workforce snapshots, but cannot import CLI, storage adapters, or provider adapters. Product applications depend inward on that boundary.

The Lervo ADE and any later surface stay outside domain authority. [ADR-0455](../decisions/execution/applications/0455-ratchet-the-platform-adapter-boundary-on-neutral-seams.md) keeps a ratchet guard that fails a new platform import outside its adapter. [ADR-0673](../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed Discord. Activity, operating, observability, and search views are rebuildable projections. Surface actions enter typed application commands; no surface owns a parallel task, chat, workflow, memory, or truth store.

## References

- [Execution and evidence specification](../specifications/execution.md)
- [Repository knowledge specification](../specs/repository-knowledge-compilation.md)
- [Script layout](repository-scripts.md)
- [Decisions](../decisions/)
