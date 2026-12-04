# Repository without a registered Node

A clone with no registered Node on its host, whatever its `dataPolicy.hubSyncEnabled`, follows [local-only activation](local-only.md). In this case, `lervo event-contract evidence` reports `authority.kind: repository_node_absent_v1` and the local runtime as the only reader, because only a Node synchronizes events to the Hub.

Retire or upgrade a stale registration for the repository first. Any matching registration requires [activation with a registered Node](hub-enabled.md).
