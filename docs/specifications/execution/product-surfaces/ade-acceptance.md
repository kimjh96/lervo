# ADE acceptance

Status: `active`
As of: 2026-11-29

This specification defines when a Lervo-owned capability is complete on the reference surface. [ADR-0672](../../../decisions/execution/applications/0672-make-the-ade-the-reference-surface-and-remove-discord.md) made the Lervo ADE that surface and retired the Discord acceptance this file held before.

## Completion rule

A Lervo-owned capability with a user-facing part requires both forms of evidence:

1. Focused core and adapter contracts.
2. A real installed ADE journey on the owner's Mac and in the ADE workflow on Linux CI, under the increment rules of the [ADE roadmap](../../../roadmap/ade.md). A change to WSL-specific behavior also passes in WSL.

Source, unit, fixture, CLI, or protocol evidence alone is insufficient. A capability without a user-facing part, such as a migration or a background service, completes on its core contract and its installed check.

The ADE renders state and collects intent. It invokes core commands and reads core queries and events. It owns no repository, work, conversation, knowledge, approval, verification, or completion authority, so a later surface can reuse the same commands without a second authority.

## Surface projections

| Capability            | ADE experience                                                                                       | Core contract                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Starting work         | An instruction, a repository, a provider, and a mode on the start screen                             | `lervo workspace start` and the workstream checkpoint      |
| Conversation          | The native conversation or the CLI conversation of a hosted provider session                         | [ADE sessions](ade-sessions.md)                           |
| Agents and rooms      | The project's hired agents, mentions, participants, and sub-conversations                            | [ADE agents](ade-agents.md), [ADE rooms](ade-rooms.md)    |
| Coordination          | Leases that grow with the paths a conversation writes, conflicts at claim time, and one pull request | [ADE coordination](ade-coordination.md)                   |
| Projects              | The registered projects and their workspaces                                                         | [ADE projects](ade-projects.md)                           |
| Evidence and activity | Turn evidence, observed and unobserved changes, and terminal status                                  | [Surface observability](observability.md)                 |

## Acceptance evidence

Every installed journey records:

- The exact ADE version and source revision, the Lervo CLI release, the repository revision, and the event schema.
- The provider and model, the role and policy hashes, and the document coverage stages.
- Token and typed cache observations, the stage profile, and the verification outcome.

Human-visible text excludes internal coordinates unless diagnostics are explicitly requested.

## Installed readiness

Installed-runtime preflight accepts optional supervision health only when `ready`, explicitly `disabled`, or dormant for the exact `workstream_inactive` reason. Bounded `unavailable` supervision makes the aggregate not ready and preserves fixed failure and reason codes for operator diagnosis. Preflight follows the node health contract; active supervision failure is not a healthy installation.

## Retired Discord acceptance

Until ADR-0672, a capability also needed a real installed Discord journey and a host-neutral conformance scenario, and this file defined Discord publication failures, delivery reconciliation, requested-runtime control, and platform limits. Those meanings described the Node-hosted Discord conversation service, which ADR-0672 removed. Stored events that carry them stay readable as history.
