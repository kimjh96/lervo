<!-- lervo-release package="@lervo/cli" version="0.102.2" schema="1" -->

## What's changed

- lervo knowledge query stores its preparation caches in shards and stores again only the shards whose entries changed, and no longer keeps file text in its cache; an unchanged repository writes no cache.
