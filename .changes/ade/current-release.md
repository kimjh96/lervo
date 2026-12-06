<!-- lervo-release package="@lervo/ade" version="0.25.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A conversation shows a quiet line when an agent names its next steps with lervo work next.
- A lervo work wait an agent runs shows as a quiet line in the conversation, Handed Lervo a wait, instead of an unknown command
- A scrolled menu's rows reach its rounded edge, with no empty band above them and no row cut along a line inside the menu.
- Editing a conversation title shows a quiet fill around it, with the focus ring only when you opened it from the keyboard, and a click that brings the window forward counts as a click, not a key.
- Handoff lines between conversations, such as answered and reported, no longer show, and in a conversation with one agent its next message names it again after a message from elsewhere.
- Sign the ADE app with one stable code-signing identity, so macOS keeps its Screen Recording grant across updates instead of dropping it.
- The conversation header no longer shows the branch icon that copied one branch name, since each agent in a conversation works on its own branch.
- The New work card drops its edge line and click ring, its participants chip and chooser stay quiet until hovered, attachments take no edge, and send is the reply card's 28 px circle.
- The reply card stays one line while you type and grows only when the text wraps or you start a new line, as before 0.24.0
- Tool lines share one name column, Lervo's own lines are named Lervo and never repeat it, cut paths start where their place starts, and Lervo notices show their severity as an icon on a faint tint instead of a bold Lervo.
