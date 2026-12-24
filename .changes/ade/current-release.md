<!-- lervo-release package="@lervo/ade" version="0.27.20" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- Give the ADE version only to the shell and the session host, so a library crate that lands during a release cannot leave a stale version.
- Let the busy conversation's memory check read the newest message, so it judges the memory instead of stopping.
- Name the lesson comparison command in the conversation's quiet line.
- Record jumps of the conversation without raising the app's peak memory
- Text from several agents writing at once reaches the conversation once a frame, so fewer frames are dropped
