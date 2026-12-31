<!-- lervo-release package="@lervo/ade" version="0.27.37" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation no longer shows some messages twice and leaves others out after its session host started again and found messages it had not kept. Each message stays in its row, and a reader up in the history keeps their place.
- A joined agent shows its reply as it grows also when the session host was too slow to answer: a refusal that comes after the read timed out is answered for, and a session is held before it reports its first status.
- A message that arrives while you read a little above the end now opens its space as it fades in, so the messages under it no longer jump down in one frame.
- Everything that opens in place opens and closes alike: the arrow points to the line's end when closed and down when open, and turns with the space and the content on one clock.
- Keep the messages in view still when a conversation shown from its saved copy learns that the copy lacked some: only the missing ones open their space.
- On a busy Mac, an agent whose program starts again takes its waiting messages at once more often. A program that does not end is stopped 8 seconds after its end began.
- Reading a few lines above the end of a conversation, you keep your place when another agent's first message arrives. The view no longer goes to the newest message by itself.
- When the names of the agents in a conversation come only after it already shows, their lines now open smoothly instead of moving the messages you read all at once.
