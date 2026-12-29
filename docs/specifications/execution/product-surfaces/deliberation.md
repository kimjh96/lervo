# Deliberation product integration

Formal deliberation is a bounded decision workflow, not a synonym for multi-agent conversation.

## Applicability and responsibility

| Situation | Default path |
| --- | --- |
| Ordinary question, progress update, or role-relevant discussion | Multi-party conversation |
| Routine code or document verification | Owning work and verification contracts |
| Independent implementation acceptance | Outcome supervision or assigned review |
| Explicit independent challenge, competing designs, consensus, or high-assurance decision | Formal deliberation |
| Ambiguous language or agent suggestion to debate | Recommend or clarify; do not start |
| Policy-detected decision point: ADR authoring, core change, design fork, agent disagreement, repeated verification failure, or consequential proxy decision | Tiered deliberation under [ADR-0460](../../../decisions/coordination/deliberation/0460-trigger-tiered-deliberation-at-decision-points.md) (proposed): Tier 0 cross-check by default, escalating by value for cost |

The application composes existing deliberation control, queue, runtime, artifact, verification, and event contracts. It owns origin correlation, but cannot decide convergence, weaken policy, or promote a decision.

## Contracts

- [Origin and participant binding](deliberation/origin-and-participants.md): durable origin, accepted routes, authorship, and policy responsibilities.
- [Surface behavior](deliberation/surface-behavior.md): presentation, publication, delivery, recovery, and process integration.
- [Bounds and resources](deliberation/bounds-and-resources.md): budgets, evidence, provider restrictions, and accounting.
- [Results and evolution](deliberation/results-and-evolution.md): outcomes, search, canonicalization, and compatibility.

## References

- [ADR-0418](../../../decisions/execution/applications/0418-retain-deliberation-as-bounded-decision-workflow.md)
- [Surface observability](observability.md)
- [ADE acceptance](ade-acceptance.md)
- [ADR-0026: Structured deliberation contracts and evidence-based convergence](../../../decisions/coordination/deliberation/0026-structured-deliberation-contracts.md)
- [ADR-0027: Deliberation boundary hardening before runtime](../../../decisions/coordination/deliberation/0027-deliberation-boundary-hardening.md)
- [ADR-0028: Same-provider role isolation and deliberation evidence binding](../../../decisions/coordination/deliberation/0028-same-provider-deliberation-runtime.md)
- [ADR-0134: Policy-Defined Multi-Role Deliberation](../../../decisions/coordination/deliberation/0134-sharded-multi-role-deliberation-policy.md)
- [ADR-0135: Resume Only from an Approved Deliberation Boundary](../../../decisions/coordination/deliberation/0135-approved-deliberation-resume-boundary.md)
- [ADR-0137: Deliberation Leases and ID-Based Diagnostics](../../../decisions/coordination/deliberation/0137-deliberation-liveness-and-diagnostics.md)
- [ADR-0142: Snapshot-Bounded Deliberation Event Scans](../../../decisions/coordination/deliberation/0142-snapshot-bounded-deliberation-event-scan.md)
- [Managed deliberation budget and runner behavior](../../managed-deliberation-budget-and-runner.md)
