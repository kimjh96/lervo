<!-- lervo-release package="@lervo/ade" version="0.27.33" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A joined agent whose session starts just after it joined shows its reply as it grows: an attach the session host refused no longer counts as one that holds.
- A message still waiting for its agent when the app ends no longer comes back to the reply card while it also goes to the agent: the session host counts it as on its way from its arrival to its answer.
- Add capture scenes for a reply on its way, agents that join with a reply and its pictures, and what a page restart brings back into the card.
- Every interface component has a folder of its own; the window looks and behaves as before.
- Give every component folder of the interface one index that other folders import.
- Hold a Stop that is pressed while a session's provider starts again, instead of refusing it.
- Name the check of whether a commit is approved in the conversation
- Name the installed version of Lervo without an article, and keep a conversation's title in its full color when it cannot be renamed.
- Screen text takes its type and color from one shared component; a message's origin names no host while Lervo runs on one; a refused reply shows its code once.
- Sending a message of several lines, or adding and deleting lines, no longer moves the conversation in one step: the message box opens and closes the space of its lines
- The quiet line for a work assignment also says when the work was sent on
- The window's sidebar, title strip, and main column, and the conversation's frame, are components of their own; the window looks and behaves as before.
- Tool output, code blocks and tables that hide more to a side fade their words there, and the fade comes and goes softly in lists too.
