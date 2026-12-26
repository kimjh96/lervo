<!-- lervo-release package="@lervo/ade" version="0.27.26" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A session now ends within its limit when macOS does not answer which programs belong to its agent. Before, the end waited for that answer without a limit.
- The status line's dot comes from the shared interface parts; its look and motion do not change.
- The tests of the memory watch no longer fail when a busy machine is slow to fill a shell variable; the app itself does not change.
- The tests of what a tool server started wait for what the session host saw, not for a time, so a busy computer does not fail them
- When the system does not say whether a program is the provider or something it started, what a finished command left is judged by the next look that can tell, and the diagnostics log says why it stayed until then.
