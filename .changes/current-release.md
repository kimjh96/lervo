<!-- lervo-release package="@lervo/cli" version="0.107.1" schema="1" -->

## What's changed

- Agents and turn ends wait less while many work calls are pending: Lervo reads each kept owner message once instead of once for every call.
- Background document upkeep no longer rewrites owner rule documents. The store never took those rewrites, so each cost an agent turn and stayed counted as waiting work.
- The turn-end document check reads and stores only what changed, so its time no longer grows with the number of documents.
