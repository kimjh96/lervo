<!-- lervo-release package="@lervo/cli" version="0.105.16" schema="1" -->

## What's changed

- A quote that is only part of a sentence the owner said is refused with owner_words_partial and the way to fix it, instead of being reported as never said.
- Finish a knowledge write whose clean-up was cut off, and name a save that Lervo kept beside its file
- Keep a file a person saves while Lervo applies or recovers a knowledge write.
- Knowledge queries list every document their text names first, however long the query is, and report the words one search leaves out.
- Lervo's background knowledge work writes nothing in a repository whose knowledge has not moved to the Lervo store, and says that the move is pending, instead of committing to the checkout's branch
- Moving a repository's knowledge to the Lervo store no longer stops at a Lervo settings file it does not know, such as the project's name and mark; those files stay in the repository
- Moving knowledge to the Lervo store no longer changes .prettierignore, so Prettier keeps formatting the files it formatted before.
- Report how long a knowledge cycle waited for its turn on the host apart from the time it worked
- Repository health reads document freshness from the knowledge store view the freshness stage writes, and an unknown measure shows its reason.
