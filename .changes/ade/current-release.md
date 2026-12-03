<!-- lervo-release package="@lervo/ade" version="0.22.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A teammate's name followed by an accent mark no longer shows as a mention pill, as the core reads it.
- An open conversation no longer keeps its agents running: their lanes follow each session without holding its provider, so an agent that rests stops after 10 minutes and starts again when a turn mentions it, and opening a conversation starts no agent
- Keyboard and focus: arrow keys fold a conversation's sub-conversations, menus and dialogs give focus back to the control that opened them, every dialog takes the focus as it opens, code blocks and opened lists scroll by keyboard, and the faded working line leaves the focus order
