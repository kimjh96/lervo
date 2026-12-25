<!-- lervo-release package="@lervo/ade" version="0.27.24" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A newly installed app takes over running conversations even after a turn's output was lost, or after a stop whose turn has ended, and the log names the conversation it still waits for
- A reply keeps saying it is queued while the agent it went to waits for your answer in the middle of its work, and after the room's member list is loaded again.
- Each reply sent while an agent works keeps its waiting mark until every agent it went to answers or ends its turn, whatever the other agents say and however many replies follow.
- End a command that takes more than half of the computer's memory, and leave the turn and its other commands running
- End the programs a finished command left even when they were started without the conversation's environment variables.
- In a team room, say why Jump to latest or an earlier page could not be read, whoever spoke first or last
- Text on the reply card and the failure cards stays readable over bright lines of the conversation in dark mode.
- Text that agents write reaches only the line that grows, so a long conversation with several agents no longer rebuilds all of its lines for each piece.
- The core hears once of a turn that the app ends because its provider stayed quiet after an output was lost, so the conversation no longer counts as working there.
- The record of the view's own moves says how to read one that crosses a hidden window. The app itself does not change.
- The record of view moves keeps a move whole when a frame arrives late on a busy Mac
- The scripted core that serves test windows also lists the roles a team can hire, so the hire menu and sheet open there. The app itself does not change.
