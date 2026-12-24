# ADR-0709: Let onboarding hire no agent

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0646](0646-lead-conversations-with-a-product-owner.md) (onboarding hired a developer as a project's first agent)
Clarified by: [ADR-0939](../../../hosts/0939-start-knowledge-upkeep-with-a-hosts-first-project.md) (Lervo's own Knowledge Steward is not a hire)
Related: [ADR-0643](../../../../execution/orchestration/0643-record-which-agents-are-lervos-own.md), [Lervo ADE projects](../../../../../specifications/execution/product-surfaces/ade-projects.md)

## Context

ADR-0646 made a team's Product Owner lead its conversations, and kept one exception: "Onboarding still hires a developer as a project's first agent; the knowledge stages use it." Every new project therefore started with a developer the owner never asked for, while the README told the owner to hire a Product Owner first. Orin found the mismatch on 2026-12-04, and Yuna decided to remove the hire (`pli_c23e0791`).

The reason given for the exception no longer holds. `lervo init --onboard` registers the developer, then packages repository skills and runs the knowledge stages. Neither reads the agent: the knowledge migration takes the repository root, and the result only printed the agent's ID as `initial agent:`.

## Decision

- Onboarding hires no agent. A new project starts with no agents.
- The onboarding stages run without one: project identity, the capability migration, and the knowledge stages, held as Lervo debt where they cannot apply yet, as before.
- The onboarding result no longer names an initial agent. Its completed stages begin with `project_identity` and no longer include `initial_agent`.
- The project's first conversation proposes a Product Owner, as ADR-0646 decides for a team without one.

## Consequences

- An existing project keeps its agents. Only `lervo init --onboard` and the `lervo project add` paths that run it change.
- `lervo init --onboard --json` drops `initialAgentId`. Nothing in the CLI or the ADE read it.
- A project whose owner hires nobody has no team until its first conversation starts, which is the state ADR-0646's start card already handles.
