<!-- lervo-release package="@lervo/ade" version="0.27.40" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A message that names agents now reaches them in a conversation that started without an agent, such as after a Product Owner could not be hired.
- A question card now opens and closes its room at the end of a conversation together with the card, so the last lines no longer jump when a question comes, goes, or changes.
- An earlier page that lands while you read above the newest message no longer moves the text by a pixel.
- Keep the whole text of a message once it was read, so a message left open stays open when the connection comes back or when you scroll away and return
- Lervo's own checks no longer stop a change because of a new security advisory about a part that change does not touch. Nothing you see or do in the app changes.
- When an agent sends a message again, the conversation above it no longer drops 20 px at once; the room closes together with the earlier copy.
- Words an agent said while the app was disconnected no longer slide in again as new ones
