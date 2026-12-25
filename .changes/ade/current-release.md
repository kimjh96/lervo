<!-- lervo-release package="@lervo/ade" version="0.27.25" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A turn that lost some of its output is no longer taken as ended while its question waits for the owner, so the agent's next work does not arrive as the answer.
- When the output that held a turn's end is lost, the app tells the core that nobody read the end, so the agent gets its next work instead of waiting for its session to end.
