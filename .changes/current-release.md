<!-- lervo-release package="@lervo/cli" version="0.105.14" schema="1" -->

## What's changed

- `lervo application attention` no longer inspects the whole repository after a commit or file change. It shows the last recorded knowledge lifecycle, marked `earlier` with the time it was recorded, and the background service records it again at most once an hour.
- Bound build output its tool could not mark in resting places, when a tag covered the same directory elsewhere in the repository
- Check every agent memory entry, whatever its kind, against each owner rule in force, and ask again only about a rule that changed. Results were never checked or marked before, and one changed rule discarded every verdict.
- Keep the record of memory checks bounded while an owner rule cannot be read.
- Read a cd, write, or git push behind a bracket or a word such as then, and judge a push after a switch by the branch it moved to
- Record in the knowledge host's cycle line why each owner-turn provider call was put off, and tell a spent cycle call apart from a full host.
- Refuse a push from a worktree, clone, or held branch the same command makes, and one after a switch before the last, instead of letting it pass unread
