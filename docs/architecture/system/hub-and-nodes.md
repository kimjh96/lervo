# Hub and node runtimes

[ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub and removed its code. A registered repository Node still runs locally; the Hub parts of these pages are history.

- [Authentication and credentials](hub-and-nodes/authentication.md)
- [Node apply and upgrade](hub-and-nodes/rollout.md)
- [Workstream and event replication](hub-and-nodes/replication.md)
- [Reader compatibility](hub-and-nodes/reader-compatibility.md)
- [Optional coordination and capability registry](hub-and-nodes/optional-coordination.md)

Coordination contract: [Hub and Node coordination](../../specifications/coordination/hub-and-node.md).

[ADR-0688](../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md) (superseded by ADR-0694, never built) planned workers, per-agent placement, and devices. [The hosts contract](../../specifications/coordination/hosts.md) is kept as history.

## Decisions

- [Signed commands](../../decisions/coordination/remote-control/0041-signed-scoped-remote-command.md) (superseded)
- [Hub runtime](../../decisions/coordination/remote-control/0149-owner-only-loopback-hub-runtime.md) (superseded)
- [Destination reconciliation](../../decisions/coordination/sync/0194-destination-bound-local-event-reconciliation.md) (superseded)
- [Node control](../../decisions/coordination/remote-control/0152-fail-closed-node-remote-control-runtime.md) (superseded)
- [Direct TLS](../../decisions/coordination/remote-control/0158-direct-tls-hub-runtime.md) (superseded)
- [Workstream replication](../../decisions/coordination/sync/0201-repository-scoped-workstream-replication.md)
- [Fleet identity](../../decisions/operations/services/0202-repository-node-fleet-identity-and-registry.md)
- [Distributed reader inventory](../../decisions/operations/trace/0332-authoritative-distributed-event-reader-inventory.md)
- [Apply](../../decisions/operations/services/0207-transactional-repository-node-apply-and-readiness.md)
- [Upgrade](../../decisions/operations/services/0214-bounded-repository-upgrade-orchestration.md)
- [Node-hosted Discord conversation service](../../decisions/coordination/conversations/0382-node-hosted-discord-conversation-service.md) (superseded)
- [Durable conversation execution result return](../../decisions/coordination/conversations/0383-durable-conversation-execution-result-return.md) (superseded)
- [ADR-0034: Project Registration and Contiguous-Cursor Event Sync](../../decisions/coordination/sync/0034-project-registration-and-event-sync-contract.md)
- [ADR-0151: Restartable Node Outbound-Sync Runtime](../../decisions/coordination/sync/0151-restartable-node-outbound-sync-runtime.md)
