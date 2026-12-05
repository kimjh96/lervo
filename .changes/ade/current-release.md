<!-- lervo-release package="@lervo/ade" version="0.23.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A long conversation fits the window again: its header stays at the top, its messages scroll, and the reply card stays in view and takes typing
- A message sent after a late output's process ended no longer loses its turn: the output left to read goes first, on the same decoder
- After a CLI upgrade, idle sessions no longer keep the replaced core running: only a running turn holds it, so every session moves to the new core between turns.
- An agent that rests no longer keeps its Claude process for hours because of a background command it left running: after 30 minutes its session rests as any other, and its next work resumes it
- An agent's profile offers Auto effort, which leaves the effort to the provider, and a new hire shows it; a refused model change names the core's own code
- Removing a conversation while the Mac is busy finishes or says why: a stopped agent ends within seconds even while Lervo reads its output slowly, and a removal Lervo finishes late is picked up
- The conversation names what Lervo did when an agent runs lervo knowledge freshness suspects or confirm.
- The working line shows one dot at its start again: blue while an agent runs a turn, faint while only background work runs, and none while agents only wait on you
- Tool, turn-time, failure, and notice lines put their carets at one height and place, and their words start where the speaker's name does
- When Lervo is slow to read an agent's output because the Mac is busy, the conversation waits for it instead of losing it, and says so once instead of repeating a notice for every chunk
- When Lervo reads the end of an agent's turn too late under load, the conversation still takes it, in the order the agent wrote it, so the agent gets messages again without restarting the session host
- When the Lervo process ends while it still owes an answer to an agent's output, the output that followed is read once, in order, so a turn's end is never recorded twice
- Work sent from another conversation now shows in a conversation of several agents, under a line that names who sent it and from which conversation, and the conversation's name opens it
