<!-- lervo-release package="@lervo/cli" version="0.105.12" schema="1" -->

## What's changed

- A session start now stays within the provider's own limit: it leaves out whole sections by name instead of losing its end, and the fixed room guidance moves into the session's system prompt.
- Background knowledge normalization now moves past a batch it cannot apply, and keeps its progress when a new commit arrives.
- Knowledge maintenance records the commit each verification starts from, so a batch that changes only documents is verified without building the workspace.
