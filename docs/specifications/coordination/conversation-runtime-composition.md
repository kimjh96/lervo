# Conversation runtime scheduling and evidence composition

This specification records behavior visible in the assessed Node runtime sources. It does not establish installed acceptance, provider compatibility, or completion of the neutral adapter migration in ADR-0455.

- [Change-loop scheduling](conversation-runtime-composition/change-loop.md)

[ADR-0673](../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed the managed read responder, the repository-work responder, and the provider reply formatting that only the Discord conversation used.

## Decisions

- [ADR-0046: Platform-neutral conversation participation](../../decisions/coordination/conversations/0046-platform-neutral-conversation-participation.md)
- [ADR-0047: Role-scoped managed conversation responses and publication evidence](../../decisions/release/packaging/0047-managed-conversation-responder.md)
- [ADR-0049: Restartable conversation deployment composition](../../decisions/coordination/conversations/0049-durable-conversation-deployment.md)
- [ADR-0143: Harden Execution-Evidence and Conversation Boundaries](../../decisions/coordination/conversations/0143-execution-and-conversation-boundary-hardening.md)
