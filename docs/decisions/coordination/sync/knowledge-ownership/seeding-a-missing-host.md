# Seeding a missing host

Status: `accepted`
Decision date: 2026-10-06
Part of: [ADR-0469](../0469-keep-background-knowledge-continuous-on-every-host.md)
Amended by: [ADR-0872](../../../knowledge/repository/entrypoints/0872-plan-the-instruction-bridge-after-migration-creates-agents.md) (a template seed keeps roots migration creates)

Each resident publishes a **host record** through the Hub holding its ADR-0466 lease at `/v1/sync/projects/{projectId}/knowledge-convergence-hosts`. The record carries exchangeable delegation scope—everything except parent agent, review, term, and state—plus policy state, owner role, publication state, resident state, and closed finding codes. Agent identities, Hub addresses, token paths, and hostnames never leave the host. The Hub keeps one record per host, at most eight per repository identity; older observations never replace newer ones.

A host without a delegation may seed one under a policy allowing seeding:

- **From a peer:** use the freshest active peer scope within policy limits. Repository identity must match. Local role contracts, profiles, and capability bindings must resolve to the peer's exact hashes; the plan revalidates suites. Only the accountable agent is local: an active agent with the parent role contract, or a newly hired `Knowledge Steward` with that role. [ADR-0477](../0477-carry-delegation-bound-definitions-across-hosts.md) amends this: before seeding, install missing bound suites, repository roles, and the asset manifest from the exact reviewed bytes another host shared through the Hub.
- **From the template:** use roots present in this checkout, and roots the structural migration creates here ([ADR-0872](../../../knowledge/repository/entrypoints/0872-plan-the-instruction-bridge-after-migration-creates-agents.md)), locally resolved role pins, and the repository's latest `repository.default.vN` suite (else `repository.default`, else its only non-pilot suite).

`lervo knowledge convergence delegation seed` runs the same reconciliation immediately.
