<!-- lervo-release package="@lervo/ade" version="0.27.35" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A conversation no longer moves by itself after it opens: it shows once its speakers' names are known, and a saved page shows only when it holds everything its session said
- A reply that the agent already has no longer comes back to the reply card when the app is killed right after it was sent
- Keep a conversation's messages still when they arrive as its view opens
- Keep each component's styles in its own folder, with the app looking the same
- Keep the reply card whole when you change conversations: it no longer loses its glass and shows it again as the next conversation's messages arrive.
- Lervo allocates less memory for each message that arrives in a long conversation.
- Let a reply's lines that come while its row opens at the live end open with the row, instead of raising the messages above by several lines in one frame.
- Name the two commands about documents nothing links to in the conversation
- The launch view and its performance mark are named once in the code; the app starts as before.
- The light over the words that say what an agent is doing goes on where it was when those words change, instead of jumping back to its start.
