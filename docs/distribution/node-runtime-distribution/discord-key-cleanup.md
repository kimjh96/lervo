# Discord key cleanup after removal

Status: `active`
As of: 2026-11-29

[ADR-0673](../../decisions/execution/applications/0673-make-the-ade-the-reference-surface-and-remove-discord.md) removed Discord. A Node configuration that still holds `discordConversation`, `discordConversations`, or `outcomeSupervision.resultOrigin` starts and writes one `node_config_discord_ignored` warning per start. Lervo deletes nothing: no Lervo path, `lervo upgrade` included, deletes or rewrites a stored configuration or token file.

## What stays

Leftover Discord keys stay in place with the warning. Neither Lervo nor an operator procedure edits a running Node's configuration. Editing it breaks the work-admission configuration digest ([ADR-0489](../../decisions/operations/services/0489-migrate-node-configurations-only-inside-the-service-transition.md)), and the next `lervo upgrade` fence then fails with `service_upgrade_config_mismatch`.

## Manual cleanup

An operator cleans up only configurations that no running Node reads, by hand, after the release:

1. Back up each whole original file to a quarantine location with the same permissions. Keep the backup for 7 days, the retention used for the Mac runtime cleanup.
2. Before each key removal, send the adversarial reviewer the target list with each backup path and configuration hash.
3. Move token files to quarantine with their original permissions. Never delete them directly.
4. After the retention period, the adversarial reviewer checks once more before the backups and token files are deleted.
5. Give the owner the list of Discord bot tokens to revoke. Only the owner can revoke them.
6. To roll a Node back to a runtime released before ADR-0673 within the retention period, first move its quarantined token files and conversation data directories back to their original paths with their original permissions. That runtime opens the bot token file during startup preflight and does not start without it.

Conversation data directories that a Node wrote under its data directory follow the same steps. Lervo no longer reads them.

## Checking a host

Each start of a Node that still reads Discord keys writes one line to its service log:

```text
Lervo Node warning: {"code":"node_config_discord_ignored","keys":[...],"entryCount":N} These fields are ignored and have no effect. Remove them only while the Node is stopped. Cleaning up the token files is the operator's choice.
```

`keys` and `entryCount` name the shape of the configuration. The line names no path, so find the file from the Node service definition that wrote the log. The line never holds a token, its file path, a webhook URL or ID, or a guild or channel ID.

"Only while the Node is stopped" excludes a `lervo upgrade` service transition in progress. Its frozen work scope refuses a changed configuration digest, so leave the file alone until the transition completes or is restored.
