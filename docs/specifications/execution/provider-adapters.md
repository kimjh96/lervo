# Provider Adapter Specification

Status: `active`
As of: 2026-08-30

Defines provider-neutral adapter telemetry, direct terminal integration, publication evaluation, and result projection. The parent [execution and evidence specification](../execution.md) defines the managed-run lifecycle and assurance levels.

- [Adapter telemetry](provider-adapters/telemetry.md): native events, usage, result constraints, process observation, and selection boundaries.
- [Direct terminal integration](provider-adapters/terminal-integration.md): handlers, reconciliation, migration, and activation readiness.
- [Publication evaluation and projection](provider-adapters/publication.md): publication evaluation, evidence tokens, and role and eligibility contracts.

## Native repository-work deadlines

Native repository-work adapters enforce the configured provider-turn deadline independently of provider output. On expiry, the adapter terminates the provider process and reports `provider_turn_timeout`, even if the process catches the signal, exits successfully, or emitted an intermediate message.

The conversation layer reserves bounded finalization time before that deadline so repository work can refresh its required checkpoint and report incomplete work truthfully.

Process observation follows [ADR-0372](../../decisions/execution/orchestration/0372-observe-managed-provider-process-state-through-adapters.md).

## Decisions

- [ADR-0012: Provider-neutral result artifacts](../../decisions/execution/providers/0012-provider-result-artifacts.md)
- [ADR-0014: Managed adapter session hardening](../../decisions/execution/providers/0014-managed-adapter-session-hardening.md)
- [ADR-0157: Claude SDK Command-Lifecycle Input Acknowledgement](../../decisions/execution/providers/0157-claude-sdk-command-lifecycle-input-acknowledgement.md)
