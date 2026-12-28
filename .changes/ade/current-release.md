<!-- lervo-release package="@lervo/ade" version="0.27.31" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation whose first instruction could not be checked for mentions now says so with its code when it opens, until your next message there.
- A reply opens its space smoothly with its first words, instead of taking their whole height in one frame.
- Capture a held answer and the line under it in the real window, at rest, opened, and closed.
- Each component of the app and the catalog sits in a folder of its own; nothing on screen changes.
- Files attached to an unsent reply or draft come back after the app ends, and the card names those that are gone.
- Lervo looks again before it closes a finished sub-conversation by itself: one you opened, or whose work goes on, stays open and its agents are not stopped. When a close fails before Lervo can say why, a line on the start screen names the conversation and the reason.
- Load the steps of removing a conversation with the first removal instead of with the start screen, which leaves more room under its size budget.
- Name 'lervo knowledge rules breaks' in the conversation's quiet line.
- Offer no command to add the provider hooks again when their check failed, because the same change would fail again
- Rows of a conversation no longer draw again by themselves 0.8 seconds after they show.
- Run what a reader's scrolling meets in its own CI suite, apart from the conversation's checks.
- Show an image at once in the reply card while it is prepared: the window now allows the picture the app itself made.
- The app's checks open the built app and see that the sidebar footer can say Lervo could not start; nothing on screen changes.
- The checks of the reply card and its questions run in a CI job of their own; the app itself is unchanged.
- The conversation's sentence for the lervo knowledge lesson-comparison command is removed together with the command.
- The start screen loads less code before it shows: the notices under the sidebar load right after the first paint, and say so there when their code cannot load.
- Work whose mentioned agent could not join now opens and names the agents that may lack your message, with Try again, instead of returning to the start screen.
