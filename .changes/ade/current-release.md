<!-- lervo-release package="@lervo/ade" version="0.24.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A message from another conversation renders its Markdown and no longer reads as the words of the agent whose tools it lands among
- A message the agent sends again word for word after the Stop hook held its turn end shows once, where the later copy stands
- A reply sent while an agent works stays inside its turn, so the turn's time runs to the agent's stop and its line no longer shows early
- An agent's questions wait in a card docked above the reply card, one at a time, with a tab for each asker and how long ago it asked; one Send answers an agent's questions, a late answer quotes them, and a withdrawn question closes its card.
- The reply card rests on one line and opens to three lines with only send while you write. It floats with no edge, attachments take their own line without edges, and its focus ring shows only for keyboard focus, until the first key.
