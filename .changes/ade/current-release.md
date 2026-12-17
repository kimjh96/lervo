<!-- lervo-release package="@lervo/ade" version="0.27.3" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A tool line, a failed command line, or a notice in the conversation opens its details above the line, so the pressed line stays where it was
- Opening another session's items starts a conversation view of its own, so rows of two sessions no longer mix; that view starts at the end and drops the reader's place and input focus, while the draft stays
- The conversation also stays bounded while the reader reads back through earlier pages
- The conversation keeps a bounded window of rows while the reader is away from its end, and an arrival that lands while a later page loads is no longer dropped
- The conversation list is a reversed virtual list laid out from its end, with rows in reading order
- The conversation list writes no scroll position when a row changes size; only a jump the reader asks for scrolls it
- The conversation measures each row while it stands above the reader, so a drag or jump past rows no longer moves the line they read
