<!-- lervo-release package="@lervo/ade" version="0.18.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A sidebar footer notice that fits on one row centers its dot and sentence with its action instead of sitting 2 pt above it
- An agent whose session fails at start no longer shows as working: its session ends as failed, and the conversation that mentioned it shows one line with the reason and the failures in a row.
- An image attached while the session host is one release behind the app shows its preview again instead of a file chip, and Stop and question answers stay available
- The conversation says what Lervo did when an agent runs a lervo knowledge store command.
- The sidebar list fades its rows at an edge that hides more rows, so a cut-off row reads as more to scroll
