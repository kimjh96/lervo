<!-- lervo-release package="@lervo/ade" version="0.27.25" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A turn that lost some of its output is no longer taken as ended while its question waits for the owner, so the agent's next work does not arrive as the answer.
- Escape in a long list opened from the status line gives the keyboard back to the line, instead of dropping it to the page.
- Keep the tests of two Rust modules in their packages' tests folders; the app does not change.
- On a busy Mac the app still finds and ends a command that takes more than half of the memory: it waits up to 10 seconds instead of 2 for the system to say what a command takes, and a command the system does not answer for no longer holds back the end of another.
- Show in the conversation when Lervo ended a command for its memory, with what it held and the limit, and keep a reply whole when a Lervo line arrives while it streams
- Text behind a menu, a list, a window, a card, or the button that jumps to the latest message no longer smears into its edge, and a bright picture behind any of them no longer washes out its words. A menu row's faint words stay readable while the row is pressed.
- The button that jumps to the latest message, and the cards that say a conversation could not open or could not show its latest messages, keep the blur of their glass as they come and go, so the words behind them no longer show sharp through them.
- The session host tells the core which sessions other session hosts run, so an agent that works under one is not started a second time under another.
- The start screen loads less: the steps only the project window and the agents' sheets take load with those windows.
- The test of the bounded view-move log no longer fails when a busy machine holds the log up; the app itself does not change.
- When the output that held a turn's end is lost, the app tells the core that nobody read the end, so the agent gets its next work instead of waiting for its session to end.
