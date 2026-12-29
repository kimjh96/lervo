# Hub and Node coordination specification

Status: `active`
As of: 2026-12-03

[ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub and removed its code. The Node pages below still hold for a registered repository Node, which runs locally without a Hub; every Hub part of these pages is history.

## Contracts

- [Authentication and authority](hub-and-node/authentication.md): remote execution.
- [Event streams](hub-and-node/event-streams.md): destination chains and reader compatibility.
- [Repository workstreams](hub-and-node/workstreams.md): replication, divergence, and permissions.
- [Agent workspace coordination](hub-and-node/agent-workspaces.md): reservations, lifecycle summaries, and local authority.
- [Capability packages](hub-and-node/capability-packages.md): optional publication and content validation.
- [Runtime lifecycle](hub-and-node/runtime-lifecycle.md): health, service stabilization, upgrades, and bounded offline replacement.
- [Hosts](hosts.md) (ADR-0688, accepted, not yet built): one Hub per organization, workers, per-agent placement, turn checkpoints, and devices.
- [Conversation runtime scheduling and evidence composition](conversation-runtime-composition.md)
- [Current clarification of semantic recovery and Node upgrade amendments](../../specs/semantic-recovery-and-node-upgrade-amendments.md)

## Idle reconciliation

[Node idle reconciliation](node-idle-reconciliation.md) defines authenticated change hints, local WAL wakeups, bounded incremental workstream verification, full-audit detection windows, and legacy polling fallback. Hints grant no authority; local operation remains independent of the Hub.

## References

- Organization deployment policy, runtime credential delivery, and signed Node fleet rollout (ADR-0228 to ADR-0236) were removed by [ADR-0560](../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md); `lervo upgrade` owns the Node stage.
- Event readers: [ADR-0332](../../decisions/operations/trace/0332-authoritative-distributed-event-reader-inventory.md).
- [Planned agent workspace specification](../execution/agent-workspaces.md).
- [Execution and evidence specification](../execution.md).
- [Repository-scoped workstream replication](../../decisions/coordination/sync/0201-repository-scoped-workstream-replication.md).
- [Destination-bound event reconciliation](../../decisions/coordination/sync/0194-destination-bound-local-event-reconciliation.md) (superseded).
- [Node remote control](../../decisions/coordination/remote-control/0152-fail-closed-node-remote-control-runtime.md) (superseded).
- [Local-first capability package supply chain](../../decisions/execution/orchestration/0210-local-first-capability-package-supply-chain.md).
- [Isolated agent workspace lifecycle](../../decisions/execution/orchestration/0222-isolated-agent-workspace-lifecycle.md).
