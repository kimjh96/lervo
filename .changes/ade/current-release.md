<!-- lervo-release package="@lervo/ade" version="0.27.38" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A message Lervo is unsure about now opens to its whole text in one motion, because the text is read before you press.
- A message you sent no longer goes missing when you leave a conversation, come back, and read earlier messages.
- A name found in a message after its words were already on screen is marked without moving the words after it, until the conversation is opened again.
- After a session host started again and found messages it had not kept, the lines a reader had opened and the answer chosen for a question stay as they were.
- An agent's name in a message stands on a neutral fill instead of a blue one, a name that called nobody has a dotted line under it, and the popover of finished work no longer says that it is done.
- An answer of several lines that an agent writes again after a held turn no longer shows a second time; it folds behind the quiet line.
- Changing conversations no longer shifts the messages and the status line, which now stand in their places from the first frame.
- Fix parts of the window that could show for a moment without their styles just after the app opens, such as the notice at the foot of the sidebar.
- Keep a sent message in the conversation until the agent's session shows it, however long that takes.
- Keep an agent whose handed command runs shown as working when Lervo's core is replaced, until the new core has read the work records.
- On a busy Mac, the app's lists of agents and conversations come sooner: the process that answers them no longer waits its turn among the agents' checks.
- Opening the sidebar again while it still folds, or the other way round, goes on from where its edge stands instead of jumping.
- Take zbus 6.12.0, which fixes RUSTSEC-2026-0752. Only the Linux app uses it, to show notifications.
- The list of conversations compares its times the same way in every language; its order does not change.
- The record of view moves tells how long the page was held before a move, and no longer writes down rows that land between a frame and its reading.
