# Identity and deployment

A role is a reusable contract, a hired agent is a durable named expert, and a provider executes one turn. An agent’s unique display name is identity metadata, separate from its role, authority, provider, and model. An executive may be named `Tarin` while holding the `ceo` role; `CEO` is not synthesized as the agent name.

A platform participant speaks for the agent. [ADR-0673](../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed the Discord deployments that presented agents through bot users or webhook sets; recorded deployment events stay readable.

Naming, role binding, channel membership, employment, provider choice, and execution authority are separate state transitions.

## Ownership and runtime validation

The `@lervo/agent-organization` domain projection replays repository events for:

- team binding
- explicit team-kind revision
- exact hired-agent membership and display-name revisions
- external-principal deployments
- channel membership
- deliberation participation

It owns lifecycle invariants independently of surfaces, provider adapters, CLI parsing, and storage.

The CLI owns explicit team binding and reclassification. ADR-0673 removed `lervo organization bind-runtime` and the Node runtime identity check that bound Discord bot or webhook coordinates. These boundaries separate domain policy, mutation coordination, and configuration parsing.

Raw external IDs and credentials never enter organization history. Stable hashes bind deployments. Standalone local operation remains available when no organization binding is configured.

## Binding and rotation

Changing execution configuration requires explicit deployment rotation: active channel memberships end, the old deployment is retired, and one immutable deployment plus its channel memberships are bound in one repository mutation.

A hired-agent role change uses an exact suspended-agent revision and retains the agent ID, display name, provider policy, and reviewed context namespace. Organization membership and deployment bindings then rotate before runtime resumes. The conversational role and separately configured managed-command role remain independent.

Exact repeated binding is a no-op. An external principal cannot be rotated away from another active agent.

## Response ownership

Managed conversation runs carry the durable speaking agent ID as root work causality. Provider and model remain turn-execution evidence. A shared role or identical message therefore cannot collapse two agents’ response ownership.
