<!-- lervo-release package="@lervo/cli" version="0.111.7" schema="1" -->

## What's changed

- A command that runs a script is no longer stopped to read rules for files written earlier; a commit still is
- A knowledge cache that Lervo could not store now stays in attention after a background inspection that could not store it either. The messages also cover what hooks could not store, and say when the issue leaves.
- A Stop hook that runs late ends only its own turn, and work given after a Stop hook held a turn counts when a notification comes before the turn ends.
- A tool call now says when its hook could not finish looking for owner rules the agent broke or for changes of its work, instead of answering as if there were none. The next call looks again, and lervo attention counts what was left.
- Check a suspected owner rule break within its whole turn, on the strong model, with copied grounds: in 201 read cases it caught 43 of 61 real breaks instead of 21.5 and confirmed 34 wrongly instead of 62.
- Repository health is refreshed at a higher priority that still yields to your own work, a prompt that finds it old names the cause, and events of several types are read faster
- Tell the next turn the summary change of every checkout the last turn ended in, and say with a background notice that the kept findings could not be read.
- The session host contract lets a client ask for a stored conversation page only when its index was brought up to the provider's transcript
- When Git cannot answer, Lervo refuses to read or write a repository's coordination records instead of opening a second, empty set of them.
