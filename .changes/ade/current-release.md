<!-- lervo-release package="@lervo/ade" version="0.27.10" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A message that waited when the owner pressed Stop is no longer written to the agent once the owner's next words lift the stop; it fails and its text comes back, as the stop promises.
- After a CLI upgrade, a session inside a turn leaves the replaced core at its next line boundary, so the new core saves the turn's end and the old one exits.
- The conversation shows a quiet line when an agent runs lervo work installed, as it does for the other work commands.
- The conversation shows a quiet line when an agent runs lervo work tested.
- The session host accepts evaluation_bundle_invalid as a role_unresolved code, so a team with one role whose evaluation bundle is invalid still lists.
