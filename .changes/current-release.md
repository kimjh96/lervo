<!-- lervo-release package="@lervo/cli" version="0.102.6" schema="1" -->

## What's changed

- A knowledge query stopped by its deadline or a failure keeps the file readings and source units its scan finished, so the next query does not start cold again.
- A turn's end is judged with its own words before its session gets the next work call; a look meanwhile holds the call as end_unjudged.
- A work look no longer reads the exit of every ended run wait or asks Git again about commits whose default-branch tips did not move, so its cost no longer grows with kept waits
- The event store, interaction, and conversation deliberation stores read their iterated rows through the one statement holder in the SQLite connection package, so a garbage collection on Node 22.13 cannot finalize a statement mid-read through a separate copy
