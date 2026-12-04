<!-- lervo-release package="@lervo/ade" version="0.22.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A teammate's name followed by an accent mark no longer shows as a mention pill, as the core reads it.
- An open conversation no longer keeps its agents running: their lanes follow each session without holding its provider, so an agent that rests stops after 10 minutes and starts again when a turn mentions it, and opening a conversation starts no agent
- Give every scrolling list one fade length, size.scrollEdge at 24 px, and reject any other fade length in the design value check.
- Increased contrast and reduced transparency now take effect in dark mode, reduced transparency makes every glass layer opaque, and reduced motion stops every fade while control colors keep their time
- Keyboard and focus: arrow keys fold a conversation's sub-conversations, menus and dialogs give focus back to the control that opened them, every dialog takes the focus as it opens, code blocks and opened lists scroll by keyboard, and the faded working line leaves the focus order
- Nothing on the working line, a finished tool line, the image viewer, or the agent and project sheets appears or leaves in one frame any more, and cached images and summaries in history no longer fade in again
- The sidebar footer notice's action drops its outline for the secondary fill, and every floating surface keeps the shadow of its layer, which a check now holds
