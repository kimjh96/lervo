<!-- lervo-release package="@lervo/cli" version="0.76.0" schema="1" -->

## What's changed

- `lervo knowledge instruction retire` commits the rule's deletion on a single host too, refuses before deleting on a host that does not own convergence or a checkout off its base branch, and keeps the rule if the commit fails, so no rule is left deleted in a working tree.
- Add the Lervo knowledge store (ADR-0687), one per project in the user-state directory: read event schema 19 for its seventeen events, including the owner rule lifecycle, and add `lervo knowledge rules`, `skills`, and `ack`, which read a repository's rule files until it migrates.
- The hosted shell names `lervo knowledge ack`, `lervo knowledge rules`, and `lervo knowledge skills` among the Lervo commands an agent runs.
