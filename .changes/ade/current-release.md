<!-- lervo-release package="@lervo/ade" version="0.27.28" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- An image saved whole in a conversation is kept when an earlier session's cut-off copy of it joins.
- An image whose saving was cut short when Lervo ended is saved whole when it is sent again.
- Changing the Mac's time zone no longer makes the session host lose track of the programs an agent started, or tell programs of a running command to end.
- Hold a stop pressed while a message or a turn is still being saved: it goes back, and the core is not asked for it.
