# Remote execution result conversation

Part of [Discord remote continuation](../discord.md).

State: `retired`.

[ADR-0673](../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed Discord and retired the Discord-first roadmap. Lervo no longer ships this capability, and no installed Discord acceptance is pending. The general rule that a published result preserves the verified response without a fixed completion preface continues in the [contextual communication contract](../../../../specifications/execution/outcome-supervision/communication.md). The text below is historical.

Return managed execution completion, failure, and publication-approved results to the originating Discord thread. Keep exact delivery, run, workstream, and assignment coordinates in durable internal evidence, outside the conversational body.

Acknowledgement proves request receipt only. Hub receipts contain verified run identity and completion status but exclude provider output. Human-visible acknowledgements and result framing use natural prose without internal identifiers.

The bounded implementation:

- Persists origin correlation before the Discord queue acknowledgement.
- Observes terminal receipts before acknowledging their lease.
- Validates exact continuation and managed-run evidence.
- Evaluates successful output under a privacy-aware writing contract.
- Retries one prepared outbound identity across restarts.

Successful publication preserves the verified response without a fixed completion preface. Rejection, execution failure, invalid evidence, blocked writing, evaluator failure, and oversized output return fixed safe status rather than raw material.

Local tests covered contextual Korean text, the exact 2,000-character boundary, and failed transport followed by restart. Retry reused the prepared outbound, result bytes, and writing evaluation without rereading or executing the work.

The real Discord Gateway to Hub to managed provider to originating-thread round trip was never observed before the removal and is no longer required.

See [ADR-0383](../../../../decisions/coordination/conversations/0383-durable-conversation-execution-result-return.md).
