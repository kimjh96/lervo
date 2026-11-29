<!-- lervo-release package="@lervo/cli" version="0.74.0" schema="1" -->

## What's changed

- A stored owner rule leaves a blank line after its frontmatter, so it passes the repository's Prettier check as written.
- Add workspace.restore and lervo workspace restore, which open a new workspace with a removed workspace's kept changes back as uncommitted changes.
- Background knowledge yields only to a running foreground turn, not a held lease, and takes one call per 15 minutes beside it; a refusal reports knowledge_foreground_yield. Convergence status and Stop read a linked worktree's repository resident.
- Keep the launch records of an open conversation's agents when a busy host passes the bound of 256, and write the records one process at a time.
- Label the host stages of lervo upgrade apart from the repository stages, so one applied in a held repository no longer reads as a broken hold.
- lervo host upgrade --follow keeps the blocked stages and their reason codes in each repository entry, so a repository blocked by a refused Node move shows node_root_move_store_diverged in --follow --status.
- lervo upgrade refuses to move a Node to another checkout whose event store lacks the old checkout's records, with node_root_move_store_diverged. Only that repository is blocked; the host follower continues with the others, and neither store is changed.
- Let a turn's end finish checking its changes on a loaded host instead of asking the agent to end the turn again.
- Let an agent continue its own idle conversation's work in another conversation instead of being refused by it.
- List every agent of a conversation in workspace.list, even one whose launch record comes before the lead's first kept record.
- Remove Discord and the Node conversation service; the ADE is the reference surface. A Node with leftover Discord keys starts and warns node_config_discord_ignored, Lervo never deletes them, a stored Discord request holds its supervision, and bind-runtime is gone.
