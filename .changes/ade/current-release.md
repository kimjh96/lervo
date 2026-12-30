<!-- lervo-release package="@lervo/ade" version="0.27.34" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation read while Lervo is being replaced keeps every message once.
- A long conversation title and the long title of its parent no longer lie over each other; each ends in an ellipsis.
- A window with agents at work asks less of the Mac: the moving highlight, dots, and rings no longer redraw the page in every frame.
- An agent shows as working while any of its work runs: a turn, a command, subagent, or monitor left after one, or a command it handed Lervo. An agent that only waits says for what and until when.
- Change nothing in the app: the pages its automatic checks open now stand among its tests.
- Cross the status line's first words in place where no clause stays, and count the agents a restart stops
- Draw only the new row when a message or a tool line arrives in a conversation: before, every row in view was drawn again, which left garbage in memory.
- Draw the ellipsis of a status sentence cut short in the color of the words it cuts
- Jump to latest no longer blinks when you scroll down again at the end of a conversation
- Name the replacement of an agent's instruction in the conversation
- Names of who speaks now stand at once, without opening their space, when an earlier page of one agent lands as the oldest message of another leaves the window.
- Opening a conversation takes less memory: the window and the start screen fade by their parts instead of as pictures of the whole window, and the install check now refuses a build whose opening goes above 270 MB.
- Renaming a conversation redraws only its title, no longer the whole window.
- Stop drawing the whole window again in each frame while a conversation opens: the wait over it now keeps its space and only fades.
- Take the fixed versions of two Linux libraries, one of which could be cut off from the session bus by a single message
- Zooming the window no longer leaves an opened conversation blank or stops Jump to latest short of the end.
