<!-- lervo-release package="@lervo/cli" version="0.102.7" schema="1" -->

## What's changed

- A knowledge query after an edit reads again only the concept files and publications whose stamps moved and stores again only the corpus shards the edit touched, instead of reading every concept and publication and storing the whole corpus.
- The check that a turn changed paths without consulting the canon that names them is kept per provider session, so a prompt shows only its own session's last turn and another session's Stop no longer replaces or clears it
