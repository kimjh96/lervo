<!-- lervo-release package="@lervo/cli" version="0.105.1" schema="1" -->

## What's changed

- A session start keeps a compaction's reset and says it could not deliver knowledge, with a code, when the knowledge store cannot open.
- Keep a session start's knowledge delivery working when an agent remembers more than 256 entries: one delivery selects at most 256, and a start whose record fails still empties the compaction's delivered set and says it could not deliver, with the failure's code.
- Knowledge convergence keeps a Claude admission when the login shell PATH changes between lookups, instead of probing the same file again until the daily probe budget runs out.
- The knowledge resident's health reads a store its first writer has opened but not yet given its tables as no resident, instead of failing with no such table: residents.
