# Commit ordering and hook failures

Preparation commits before context. Declaration commits after repository work. Reference and turn commit together before Stop.

Missing context during mid-turn hook activation emits no event or receipt and requests one bounded continuation.

Any valid re-entered Stop marked `stop_hook_active` creates no observation or receipt, even when preparation exists. It returns empty success unless the session's launch record names an agent and the commitment gate refuses it again, at most three refusals in one turn by the gate's own count, or names unchecked waits ([agent commitments and the Stop gate](../../../knowledge/knowledge-store/agent-commitments.md#the-stop-gate)). The gate reads the agent's commitments and records only its own events.

Malformed input, stale declaration, and persistence failure fail closed.
