# Executive coordination and authority

## Decisions and effects

Executive effects use the same authority paths as every other agent: assignments and workstreams. The Lervo ADE is the reference surface.

- [ADR-0560](../../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed the multi-team operating report, the executive policy evaluator with the CEO evaluation, and the organization-executive coordinator with its Discord and repository effect adapters.
- [ADR-0673](../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Node-hosted Discord conversation and its administration actions, and made the ADE the reference surface.

No consequential effect waits for an owner approval ([ADR-0452](../../../../decisions/foundation/0452-open-collaboration-by-default-with-authority-at-consequential-effects.md), as amended by ADR-0561). Each of these effects is cross-checked by an independent session, made reversible, and reported after the fact with an undo command:

- repository writes
- deployment
- external messages
- spend above budget
- hiring beyond headcount
- irreversible deletion

Approvals stay as recorded evidence, not as admission gates. Budgets and loop guards are backstops.

## Executive role and evidence

`ceo` is a built-in role template. This repository's `product-owner` role extends it and may hire and delegate ([ADR-0637](../../../../decisions/execution/applications/0637-build-projects-agents-and-conversations-in-the-ade-on-the-core.md)). An agent with that role is the owner's operational proxy, not a second owner authority. It may run shell work and request filesystem changes, network access, messaging, deployment, data changes, and `computer.use` under the same cross-check, reversible-effect, and notice rules as every other agent.

Computer use is an explicit capability-package permission. A provider feature name, an installed MCP server, or a browser tool does not prove that a particular run received or used it. The runtime keeps selected, loaded, activated, injected, and used evidence as separate claims.

## Conversation

Ordinary agent conversation stays read-only unless an existing authority path creates or changes an assignment, a workstream, or an external effect. Bounded discussions reuse Lervo deliberation for evidence, disagreement, decision rules, and termination. Each agent speaks as a distinct participant.
