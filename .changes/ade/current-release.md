<!-- lervo-release package="@lervo/ade" version="0.17.1" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A session whose working directory is missing or not a directory fails to start with working_directory_unavailable instead of starting a terminal in the home directory
- A turn's time drops units that are zero, such as 1m instead of 1m 0s, and long text in the reply card scrolls to the card's edges
- Close a native session's decoder in the resident core when the session ends, so ended sessions no longer count against the core's 256 open decoders, and name the ended run's decoder in the exit report
- Conversations, agents, and roles changed with the Lervo CLI or by another session show in the sidebar at once, and a list that failed while Lervo was starting loads once it answers
- Name the sessions the session host runs on a room join, for a resident core that continues an agent's running session instead of starting a second one
