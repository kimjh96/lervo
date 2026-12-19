<!-- lervo-release package="@lervo/cli" version="0.102.9" schema="1" -->

## What's changed

- A knowledge query after an edit keeps only each unit's id, version, and kind in its source-unit cache, so it reads about a third of the bytes it read before; the first query after upgrading extracts every source again.
- A knowledge query on an unchanged repository builds its lexical index without checking, copying, or hashing each document's text again when its content and labels have not changed; the first query after upgrading analyzes every document again.
- A session that continues another after its transcript reached the bound now takes that session's place in the launch records, so a later turn never starts the old session again under its removed ID.
- A work look keeps its landing judgments while main's tips and history stay, so it no longer asks Git again about the same open results at every look.
