# Commit ordering and hook failures

Preparation commits before context. Declaration commits after repository work. Reference and turn commit together before Stop.

Missing context during mid-turn hook activation emits no event or receipt and requests one bounded continuation.

Any valid re-entered Stop marked `stop_hook_active` creates no observation or receipt, even when preparation exists, and returns empty success. Only a conversation's reconciliation and a [name no work backs](../../../knowledge/work-records/names.md#a-name-without-work-stops-the-turn-once) may refuse the first Stop ([ADR-0700](../../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)).

Malformed input, stale declaration, and persistence failure fail closed.
