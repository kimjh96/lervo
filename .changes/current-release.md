<!-- lervo-release package="@lervo/cli" version="0.102.13" schema="1" -->

## What's changed

- A served Stop that follows a block in the same turn answers at once instead of waiting about 22 seconds for its after-hold judgment, which never holds the turn again; the judgment runs on parked.
- Background knowledge no longer fails a cycle when paid provider admission probes spent their budget: the budget reopens every 24 hours, a spent budget leaves the provider unadmitted for now, and refused probes no longer lengthen a provider pause.
