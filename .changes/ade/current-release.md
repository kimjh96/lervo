<!-- lervo-release package="@lervo/ade" version="0.27.28" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A line you press as new items arrive in a long conversation now opens. Before, older messages could join the list at that very moment, and the press, the focus, or the text you had selected in view was lost.
- A message leaves the reply card the moment you press Enter and shows in the conversation at once, so pressing Enter again on a busy Mac never sends it twice. One that cannot be sent comes back to the card, and one on its way when the app closes is not lost.
- An image saved whole in a conversation is kept when an earlier session's cut-off copy of it joins.
- An image whose saving was cut short when Lervo ended is saved whole when it is sent again.
- Changing the Mac's time zone no longer makes the session host lose track of the programs an agent started, or tell programs of a running command to end.
- Hold a stop pressed while a message or a turn is still being saved: it goes back, and the core is not asked for it.
- Images in a reply or first instruction now reach every agent it mentions, not only the lead.
- Remove the Hub connection notice that nothing could show
- Say in the conversation when an agent answers for an owner rule break that Lervo found in text it committed.
- Words an agent says after an answer a hook held fold behind one line under the answer, which opens each at its own place.
