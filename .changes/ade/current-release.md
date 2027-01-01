<!-- lervo-release package="@lervo/ade" version="0.27.37" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation no longer shows some messages twice and leaves others out after its session host started again and found messages it had not kept. Each message stays in its row, and a reader up in the history keeps their place.
- A joined agent shows its reply as it grows also when the session host was too slow to answer: a refusal that comes after the read timed out is answered for, and a session is held before it reports its first status.
- A line that opens now goes on to the new height when what it shows grows or shrinks meanwhile, instead of jumping there once it is open.
- A message that arrives while you read a little above the end now opens its space as it fades in, so the messages under it no longer jump down in one frame.
- An agent whose session ends and starts again while its messages are read shows every message, and its first words open their space instead of taking it in one frame.
- Changing conversations no longer leaves the styles of each view it closes in memory, so the window grows about half as much over many changes.
- Changing to a conversation whose messages are still being read no longer empties the window for a moment: the one you leave stays until the next is ready. After 0.3 seconds, the window says that it is opening the conversation.
- Everything that opens in place opens and closes alike: the arrow points to the line's end when closed and down when open, and turns with the space and the content on one clock.
- In an open conversation, a line that arrives late now goes to the bottom instead of between the lines already shown, and a sent message keeps its place when a session is read again.
- Keep the messages in view still when a conversation shown from its saved copy learns that the copy lacked some: only the missing ones open their space.
- Lervo now keeps a count, on this computer only, of messages that reach a conversation late, so that how often this happens can be measured. The record holds times and counts, never words.
- Messages sent while an agent restarts now reach it in the order they were sent.
- On a busy Mac, an agent whose program starts again takes its waiting messages at once more often. A program that does not end is stopped 8 seconds after its end began.
- Page Up pressed at the end of a conversation as another agent's first message joins it now moves up the page. The list measured the rows above again in those frames, and each correction ended the key's scroll.
- Read what joined agents said back to the first message as you scroll up, where only the newest part of each showed with nothing said. Rows you read stay when Lervo connects again.
- Reading a few lines above the end of a conversation, you keep your place when another agent's first message arrives. The view no longer goes to the newest message by itself.
- Reading a little above the end of a conversation, you keep your place when messages above you grow, instead of being taken down to the end
- The first message of an agent that starts in the open conversation opens its space smoothly instead of showing at once
- When another agent speaks in a conversation, also when its message arrives late, the messages you are reading stay where they are
- When Lervo opens, the agents and conversations in the sidebar appear together where they stay, instead of the agents pushing the conversations down. Lervo waits up to 1.3 seconds for them, so its logo can show up to 0.8 seconds longer.
- When the names of the agents in a conversation come only after it already shows, their lines now open smoothly instead of moving the messages you read all at once.
- Your sent message no longer moves up, or disappears while you read above the end, when another agent's line reached the conversation first.
