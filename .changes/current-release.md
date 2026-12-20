<!-- lervo-release package="@lervo/cli" version="0.104.0" schema="1" -->

## What's changed

- A worktree sync no longer replaces a .lervo file that another Lervo command in the main checkout wrote after the sync compared it; the path is reported as a conflict and the newer bytes stay in place.
- Back-link repair runs as its own knowledge worker step whenever no convergence stage is in flight, rebuilding the relation web itself, instead of only inside a freshness cycle while convergence is parked.
- Checkout .lervo sync keeps each checkout's own state, data, and delegation files out of worktrees even when the main checkout has no .lervo/.gitignore.
- lervo work tested runs a test program on the checkout's commit and records the run as evidence, and work done judges tests role checks from those runs without asking a forge.
- Lervo's pre-commit hook now shows what a gate that let the commit run printed, such as the documents the commit makes suspect; a gate stopped at 2 seconds still shows only its marker line.
- Memory selection on each tool hook reads only the owner rule set's digest, not every rule's text, to mark entries unchecked against canon.
- Require an owner rule's enforcement profile to cover every action of its scope, and report each uncovered action as scope_uncovered.
