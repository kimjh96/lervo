# Capability packages

> Historical: [ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, and [ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed `lervo capability publish` and `lervo capability pull`. No package is published today.

## Publication authority

Hub capability publication is optional distribution, not a prerequisite for local execution. Project publications require an authorized destination and project coordinate; public publications remain explicitly selected. `capability.publish` and `capability.read` are separate bearer permissions.

## Content and storage

Immutable envelopes bind validated package content hash, scope, publisher principal, and publication time. Each record also has a verified structured header containing `capability_package`, package kind, manifest schema version, file count, total bytes, and `secretMaterial: excluded`. Filesystem storage uses deterministic two-hex ID sharding.

Documents use shared-context publication coordinates and CAS bytes. Repository knowledge has no bundle exchange since [ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed OKF. These content classes remain distinct and independently validated.

Same-content retries are idempotent; different content at one ID and version conflicts. Hub storage and responses exclude bearer values and MCP credential values.
