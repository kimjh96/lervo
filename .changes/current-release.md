<!-- lervo-release package="@lervo/cli" version="0.105.7" schema="1" -->

## What's changed

- A workforce change waits at most 3 seconds in all for locks other writers hold, however often it rereads inputs another writer changed.
- Keep a check that failed on a commit an agent pushed as that agent's lesson, with its reason and files, and bring it before the next edit of those files.
- Keep a document freshness gap when a range the resident could not check was dropped for capacity, and say how many were dropped or that the number is unknown.
- Keep the end of a wait an agent handed Lervo until a call tells it, so a later result beside an open step no longer hides it
- lervo terminal coverage and terminal budget read only the runs of the turns they show instead of verifying and reading the whole event history
- lervo terminal coverage shows, for each turn, which owner rules reached the agent and which the agent said it applied, each with its evidence, or unknown with the reason.
- Repository watches notice the first file put into an empty or just-created directory, instead of missing it until another change in the checkout.
- The knowledge resident reads the repository once each time its watch arms, so a change made while the watch was down or before it first started is no longer left until the next edit.
- Tool hooks check the event writer coordinate against its own schema version only, so each read no longer grows with every new version.
- Tool hooks no longer slow down with every memory kept: a memory's path is compiled into a pattern only when it can match the call's path.
