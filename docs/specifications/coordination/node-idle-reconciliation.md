# Node idle reconciliation

Status: active
As of: 2026-12-30

## Scheduling and authority

A repository Node does its work locally and talks to no Hub ([ADR-0694](../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md)). The loop that publishes supervision results waits for a change of the local event head. Every event-store commit pings the subscribers of its database, and a watch on the database directory, including the WAL, notices a writer that does not ping ([ADR-0602](../../decisions/knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md)). The watch compares the committed head before it wakes, uses no timer, and never captures Git snapshots. `packages/project-storage/src` owns the watch as `watchProjectEventChanges`.

## History

[ADR-0397](../../decisions/coordination/sync/0397-event-driven-node-idle-reconciliation.md) also let an idle Node wait for an authenticated Hub hint and check replicated workstreams. Both left with the Hub:

- [Hint protocol](node-idle-reconciliation/hint-protocol.md): authentication, recovery, failures, and notification limits.
- [Workstream integrity and capacity](node-idle-reconciliation/workstream-integrity.md): verification, cache limits, and detection windows.
