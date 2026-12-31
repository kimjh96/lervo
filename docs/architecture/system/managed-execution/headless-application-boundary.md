# Headless application boundary

## Purpose

The headless application boundary rebuilds these projections:

- assignment graph
- attempt
- resource
- completion evidence
- operating attention

Root heartbeat evidence, inspected through `lervo agent inspect`, and managed-process point-in-time evidence remain separate.

## Current contract

- `@lervo/application-contract` owns public shapes.
- Pure projectors compose existing authorities without bypassing lease, approval, verification, event, or recovery rules.
- `lervo application attention` is the remaining application query.

[ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md) removed:

- the next-action governed loop
- the bounded unattended scheduler
- the operating liveness report
- the product-host protocol

## References

- [Specifications and decisions](../managed-execution.md)
