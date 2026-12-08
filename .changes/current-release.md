<!-- lervo-release package="@lervo/cli" version="0.95.1" schema="1" -->

## What's changed

- An owner rule captured while turns run is cross-checked in the cycle that assessed it, outside the foreground share spacing, so it no longer waits a second share with later owner messages queued behind it.
- Derive the enforcement profile of a newly stated owner rule while team turns run, and stop one rule whose calls keep waiting from holding back the others.
