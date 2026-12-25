<!-- lervo-release package="@lervo/ade" version="0.27.23" schema="1" -->

Needs the Lervo CLI 0.105.2 or later.

## What's changed

- A message sent into a conversation that shows agents' work alone no longer hides the rows before it for a moment
- Keep what a program that was meant to outlive its command started, such as the work of a batch under nohup, instead of ending it.
- State in the code and its tests which two cases still change the first rows a conversation shows; nothing a person sees changes
- The scripted core that serves test windows can list a team, so mention checks in a real window can be repeated. The app itself does not change.
