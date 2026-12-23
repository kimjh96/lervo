<!-- lervo-release package="@lervo/ade" version="0.27.14" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation already on screen as the app starts or reconnects reads its first page by the version of the session host that answers, so text sent at that moment is not missing.
- After a removal, the note about folders Lervo could not name says that it may no longer have their records, not that it has none.
- Opening a conversation while its reply grows shows each piece of text once: none is added a second time, and none sent while the conversation loads is missing.
- Stop an open conversation from filling the Mac's memory. The app kept graphics memory each time a message arrived or a conversation opened, up to 11.4 GB in 55 minutes, and a Mac with 24 GB froze.
