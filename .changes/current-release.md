<!-- lervo-release package="@lervo/cli" version="0.106.7" schema="1" -->

## What's changed

- A sent-back break of committed text is told once more when no open work record holds it, and an answer a review refused stays refused.
- A turn's end finds its session's prepared context through the run's own events, instead of reading every prepared context of the repository.
- An agent answers for a sent-back break of committed text, another session reviews the answer, and a turn's first end asks about a break nobody answered.
- Keep the knowledge ledger's saved fold across installs when its rules did not change, so the first commit check after an upgrade no longer reads the whole ledger again.
- The provider tool hook says with a code when a commit, push, merge, or claim ran without a finished rule check and neither the store nor the marker kept a record of it.
