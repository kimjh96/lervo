# Product-owner delegation

## Scope

A project's product owner sets priorities, makes decisions, and staffs missing roles for its own project team. It may hire agents and delegate assignments only within that project, under the bound role, budget, delegation-depth, responsibility-path, and capability-ancestry constraints. The product owner is not a router: agents mention one another and hand work to each other directly.

Hiring a product owner is offered in the Lervo ADE sidebar and is never required ([ADR-0637](../../../../decisions/execution/applications/0637-build-projects-agents-and-conversations-in-the-ade-on-the-core.md)). A project without a `product-owner` role gets one from a template the core ships when it first hires a product owner.

## Hiring path

Hires and assignments go through the core workforce operations: `lervo agent`, `lervo assignment`, and workstream operations, with roles resolved through `lervo role list|show|validate`. Agents turn natural-language requests to hire, assign, hand off, or retire agents into these operations themselves. When authority or scope is unclear, they record one bounded pending decision. The ADE calls the same core commands and holds no hiring authority of its own.

[ADR-0673](../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Node-hosted Discord conversation and its `workforce_agent_hire` effect. Hired agents, roles, and the workforce registry stay, and each has a caller other than Discord.

## Headcount and escalation

- The product owner hires within headcount without asking.
- A hire beyond headcount is a consequential effect. It is cross-checked independently, made reversible, and reported after the fact, never held for owner approval.
- Past the escalation bound, a hire beyond headcount is held as Lervo debt (ADR-0453, as amended by ADR-0561).
- Lervo maintenance agents record their origin as `lervo` and count toward neither the team headcount nor the registry bound.

## Enforcement

The workforce store enforces role resolution, unique explicit naming, maximum delegation depth, repository capacity, and capability-package ancestry.
