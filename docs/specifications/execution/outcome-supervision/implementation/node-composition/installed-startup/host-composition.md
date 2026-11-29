# Host composition

`openNodeSupervisionService` composes the existing native owner, canonical readers, effect adapters, exclusive owner lease and serial change loop without a Hub dependency. Opening validates the installed binding; `start` activates the loop once; `close` cancels active provider work, removes watchers and waits for shutdown.

Local unavailable-work tests verify startup and cleanup without launching a provider; they do not prove a completed positive local journey.

Stock Node startup opens the service with its existing transport and conversation runtimes. Node `start` activates supervision; shutdown closes supervision before its conversation delivery adapter. Failed startup closes already opened resources. The deployment entrypoint delegates current-credential Hub transports and idle hints to a dedicated transport composition module.

## Result origin and delivery

[ADR-0673](../../../../../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed `outcomeSupervision.resultOrigin` and the Discord speaker that supplied a request-bound origin. A Node ignores a `resultOrigin` that a configuration still names and warns with `node_config_discord_ignored`, and `lervo upgrade` removes the key. An installed Node therefore has no conversation delivery adapter: accepted results stay in canonical workstream and artifact records without external delivery.
