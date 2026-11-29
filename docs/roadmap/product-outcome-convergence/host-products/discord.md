# Discord remote continuation

State: `historical`

Part of [Paperclip-, Buzz-, loop-, graph-, and host-product outcomes](../host-products.md); its product-convergence acceptance baseline and state definitions apply.

Superseded by: [ADR-0673](../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md). Lervo no longer ships the Discord adapter or the Node-hosted Discord conversation service. The entries below are historical; their states are the last recorded ones.

- [Authenticated exact-workstream intake](discord/authenticated-intake.md): `installed-proven` for guild intake.
- [Natural-language conversation routing](discord/read-only-conversation.md): `delivery required`. Realtime lifecycle and bounded nickname administration are implemented; post-deployment human-turn p95 acceptance remains open.
- [Role-backed multi-party conversation](discord/multi-party-conversation.md): `delivery required`.
- [Remote execution result conversation](discord/execution-results.md): `delivery required`.
- [Mac-offline source handoff](discord/source-handoff.md): `delivery required`.

## References

- [Discord-first remote continuation intake](../../../decisions/coordination/conversations/0381-discord-first-remote-continuation-intake.md)
- [Node-hosted Discord conversation service](../../../decisions/coordination/conversations/0382-node-hosted-discord-conversation-service.md)
- [Durable conversation execution result return](../../../decisions/coordination/conversations/0383-durable-conversation-execution-result-return.md)
- [Natural-language Discord conversation routing](../../../decisions/coordination/conversations/0384-explicit-discord-read-and-continuation-modes.md)
- [Distinct Discord identities for hired agents](../../../decisions/coordination/conversations/0385-distinct-discord-agent-identities.md)
- [Realtime conversation effects and lifecycle](../../../decisions/coordination/conversations/0388-realtime-conversation-effects-and-lifecycle.md)
- [Agent workspace lifecycle](../../../roadmap/onboarding/agent-workspace-lifecycle.md)
- [Repository-scoped workstream replication](../../../decisions/coordination/sync/0201-repository-scoped-workstream-replication.md)
