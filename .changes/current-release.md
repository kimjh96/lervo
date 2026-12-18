<!-- lervo-release package="@lervo/cli" version="0.102.2" schema="1" -->

## What's changed

- A turn end the work records answer late is logged with its session's digest, the messages and calls its turn was of, and how many work steps it waited behind, so each late end can be traced from the core log alone.
- lervo knowledge query stores its preparation caches in shards and stores again only the shards whose entries changed, and no longer keeps file text in its cache; an unchanged repository writes no cache.
- The knowledge resident's agent memory step reads the store's deliveries once per cycle instead of once per queued turn, so a repository upgrade is no longer kept past its 15-minute wait behind a step that took hours.
