# Lervo System Architecture

Status: `active`
As of: 2026-12-03

## System shape

```text
user or platform
  -> Lervo CLI / conversation boundary
  -> policy and capability evaluation
  -> context selection and exact delivery receipt
  -> managed provider adapter (Codex or Claude)
  -> repository change and verification
  -> local event store + CAS
```

The local project is the execution authority.

## One host

[ADR-0694](../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, the workers, and the WSL host, and superseded ADR-0688. Lervo runs on the owner's Mac: every project's knowledge resident runs there in `standalone` mode, and a repository Node, where one is still registered, is a local resident runtime that talks to no Hub. A second host needs a store export and import, or a Hub rebuilt from a new decision. A per-session shim owns each provider process, so restarting or upgrading the session host leaves agents running. Direct provider terminals use a narrower native-hook path with separate evidence limits; see [managed execution](system/managed-execution.md).

## Major boundaries

- [Project, storage, workspaces, and capabilities](system/project-and-storage.md)
- [Managed execution and terminal evidence](system/managed-execution.md)
- [Agent organization and project teams](system/agent-organization.md)
- [Repository knowledge, document ownership, and search](system/knowledge-and-context.md)
- [Node runtimes](system/hub-and-nodes.md); its Hub pages are history since ADR-0694
- [Product surfaces](../specifications/execution/product-surfaces.md): the Lervo ADE as the reference surface and its acceptance over the same application boundary.

## Data ownership and failure

[Data ownership and failure boundaries](data-ownership-and-failure.md) defines canonical ownership, sync defaults, and fail-closed recovery rules.

## Package direction

Contracts and schemas do not depend on provider adapters or applications. Domain packages depend on contracts; storage and provider packages implement ports; applications compose them. Next to the applications, `@lervo/repository-knowledge-runtime` is the shared composition seam for provider strategies: its background knowledge work picks a provider at run time, so it maps that provider to the adapter's no-capability JSON invocation strategy for the knowledge compiler. Only applications and that runtime may have production dependencies on the Claude and Codex provider adapters. `scripts/quality/check-package-boundaries.mjs` enforces this graph.

The schemas package compiles its validators during the build and exposes the same provider-neutral runtime validation facade. [ADR-0503](../decisions/execution/verification/0503-compile-schema-validators-at-build-time.md) defines generated artifact ownership and exact error compatibility; the compiler stays outside runtime validation, and each schema's generated validator is read from its own file when that schema is first looked up ([ADR-0844](../decisions/execution/verification/0844-load-each-schema-validator-on-first-use.md)).

The application contract is a contract package, not an application implementation. The work controller may depend on provider-neutral contracts and workforce snapshots, but cannot import CLI, storage adapters, or provider adapters. Product applications depend inward on that boundary.

The Lervo ADE and any later surface stay outside domain authority. [ADR-0455](../decisions/execution/applications/0455-ratchet-the-platform-adapter-boundary-on-neutral-seams.md) keeps a ratchet guard that fails a new platform import outside its adapter. [ADR-0673](../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed Discord. Activity, operating, observability, and search views are rebuildable projections. Surface actions enter typed application commands; no surface owns a parallel task, chat, workflow, memory, or truth store.

## References

- [Execution and evidence specification](../specifications/execution.md)
- [Repository knowledge specification](../specs/repository-knowledge-compilation.md)
- [Script layout](repository-scripts.md)
- [Decisions](../decisions/)
