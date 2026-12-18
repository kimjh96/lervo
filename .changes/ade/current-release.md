<!-- lervo-release package="@lervo/ade" version="0.27.6" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A reply streaming across the reader's middle now waits as soon as a scroll moves the middle above its bottom, instead of growing under the reader until the visible rows change
- Opening a native conversation again reads only what its transcript gained since the last open, when the core can resume a read, instead of the whole transcript
- Say carriesContinues on core.open and room.join to a core that lists session.continues, so a resting agent past the transcript bound starts a session that continues the old one
- Session host carries a conversation index to the new session that continues an earlier one, so the earlier items stay after a transcript rotation and a rebuild never drops them
