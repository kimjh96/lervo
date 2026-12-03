# Agent commitments

Status: `active`
As of: 2026-12-02

An agent no longer records commitments with commands of their own. [Work records](../work-records.md) take their place, with [`lervo work`](../work-records/commands.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). Stored commitments still read until they move ([agent memory entries](agent-memory-entries.md#commitments)).

## The Stop gate

There is none. Lervo never refuses the end of a turn for work an agent holds.

### When the gate cannot check

CLI 0.80.0 recorded `agent.commitment.gate_unchecked` then. Nothing records it now ([commitment events](commitment-events.md)).
