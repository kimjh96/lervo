<!-- lervo-release package="@lervo/cli" version="0.106.2" schema="1" -->

## What's changed

- A tool call reads the role, the plan ledger, and the check against canon only for the memory it selects, so choosing memory no longer costs time for entries the call does not use.
- Keep the answered pages of a document freshness finding when the next page's provider call is deferred, and reuse them while the finding asks the same, so a finding of several pages finishes one call at a time.
- Knowledge convergence can generate, review and apply a whole batch of documents in one resident turn
