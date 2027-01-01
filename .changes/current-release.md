<!-- lervo-release package="@lervo/cli" version="0.111.15" schema="1" -->

## What's changed

- After an edit of code alone, Lervo keeps the recorded inspection of a repository's knowledge instead of running it again.
- The processes that serve hooks keep the knowledge stores they use open, and an open event store keeps the pipes it pings, so recording a delivery makes fewer file events on macOS.
- Tidying build output no longer skips what was installed in a repository because one of its worktrees was removed during the pass
