<!-- lervo-release package="@lervo/ade" version="0.27.26" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A chosen answer to a question keeps its selected fill under the pointer, and a chosen Other line keeps it while the person writes, instead of paling to the hover fill
- A conversation now opens once with the messages of every agent in it, and no longer shows older messages that then move.
- A conversation title and an agent name show a quiet fill under the pointer and keep the keyboard focus on the name after Return or Escape
- A held control keeps its hover look instead of flickering to a darker step, and the mark, mention, and fold use the shared design system controls
- A message sent from far up a long conversation always comes into view, also when it arrives just as the view starts going to the end.
- A message sent into a conversation that shows agents' work alone no longer hides the rows before it for a moment
- A message that arrives at the live end opens its space as it fades in, instead of pushing the conversation up in one frame.
- A question's options and the first run's ways to add a project use the shared controls and fill under the pointer
- A reply that grows while its row opens shows that growth as it comes, instead of all at once when the opening ends.
- A session host no longer starts an agent's next session beside the earlier one it still runs, when another session host has already recorded that next session.
- A session now ends within its limit when macOS does not answer which programs belong to its agent. Before, the end waited for that answer without a limit.
- A slow scroll up from the end of a conversation leaves the end as soon as the app is told of it, also while a tool line opens.
- A swipe along wide code that also rises a little no longer stops the conversation from following its newest rows.
- An agent that joined a conversation keeps showing what it says after the app fell behind, and each part that could not be read says so in its place
- An image in a message and a thumbnail in the attachment tray use one shared image button that brightens under the pointer
- Ask the core for the mark of an answer a Stop hook held, and keep that mark out of the conversation until its closing row ships.
- Fast scrolling up a conversation stops at the top less often: earlier messages are asked for sooner.
- Keep rows moving with the reader on a hard scroll up through earlier messages that load late. They no longer drop back at the top.
- Keep the end of the conversation in view when another agent's reply joins above the newest line, a reply grows slowly, or the window gets shorter. Growing replies no longer pull a reader back or drop the lines under them.
- Lervo now records how each scroll of a conversation was shown, in numbers only and on this computer, so a stutter can be traced to its cause.
- Name the `lervo knowledge duties` command in a conversation's steps.
- Pressing End, or Command with the down arrow, in a conversation goes to its latest message. In a long conversation with several agents it could stop partway.
- Reading up after the window changed its width no longer moves the rows back: each row is measured again at the new width.
- Reading up fast through a long conversation keeps its pace and its place where an earlier page loads.
- Reading up to the top of a long conversation no longer draws a long frame as earlier messages arrive, and the rows no longer move up there.
- Scrolling up right after the window is made larger no longer jumps past where the reader scrolled.
- Scrolling up through a long conversation stops far less often at the top while earlier messages arrive.
- The conversation keeps following the newest message when many arrive quickly and its window is full, where it could stop and show Jump to latest with nobody scrolling. A slow scroll up leaves the newest message right away while others arrive.
- The conversation stays at its live end when the web view tells late where it stood, instead of stopping a little above it.
- The hire sheet's role and the project sheet's location now use the shared boxed field look, with a pointer step, a press, and the focus ring inside the edge.
- The looks at a session's programs and the measure of a command's memory read the system's answer through the same function, with the same time limits as before.
- The status line's dot comes from the shared interface parts; its look and motion do not change.
- The tests of the memory watch no longer fail when a busy machine is slow to fill a shell variable; the app itself does not change.
- The tests of what a tool server started wait for what the session host saw, not for a time, so a busy computer does not fail them
- When an agent's next turn waits because this Mac is low on memory, its conversation says so, and why, until a turn runs
- When the system does not say whether a program is the provider or something it started, what a finished command left is judged by the next look that can tell, and the diagnostics log says why it stayed until then.
