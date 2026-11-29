# Product-owner delegation

## Scope

The central executive may delegate a repository product owner to one exact team. That owner may request `agent.hire` and `assignment.delegate` only for that team, within the bound role, budget, automation-depth, responsibility-path, and capability-ancestry constraints.

A hire creates a child workforce identity with no external speaker deployment. Organization-wide policy changes, other teams, external application creation, and token issuance remain outside project-owner authority.

## Managed hiring effect

[ADR-0672](../../../../decisions/execution/applications/0672-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Node-hosted Discord conversation that offered this effect. The managed-conversation effect `workforce_agent_hire` accepted only an exact `name`, installed `roleId`, and provider choice of `codex`, `claude`, or `any`. Runtime configuration required the responding product owner's hired-agent and organization binding. Execution fixed the parent to that product owner and responsibility to the current repository.

The workforce store enforces role resolution, unique explicit naming, maximum delegation depth, repository capacity, and capability-package ancestry.

Human owners and separately admitted agent effect requesters could trigger the effect; ordinary conversation and shared-channel membership could not.
