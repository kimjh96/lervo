<!-- lervo-release package="@lervo/ade" version="0.26.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A message from another conversation ends its sender's speaker line with one arrow that opens where it came from, where it ran, and when it was sent.
- A working conversation's row in the sidebar shows a count after three agents' marks, so a folded parent never hides an agent working in its sub-conversations.
- An unsure message that runs past two lines shows its caret from its first paint instead of a frame later.
- Changes in place no longer cross or flicker: old content leaves before new content arrives, content you have seen stays at least 0.8 s, a burst of quick changes shows only the last, sizes and gaps open and close smoothly, and nothing jumps after it first appears
- Renaming a conversation or a project in the sidebar no longer rings its row on every press; the ring shows only when the keyboard moved the focus into the field.
- The reply card and the question card are lighter glass, and the New work card is lighter in light mode with its first line 12 px from its top.
- The session host asks a core that advertises decoder.peer_sender for the agent that sent each delivered turn and passes it on as the message's fromAgentId, so the conversation can know the sender without reading a name a session gives itself.
