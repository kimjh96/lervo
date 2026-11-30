<!-- lervo-release package="@lervo/ade" version="0.16.2" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- Move new work to an upgraded Lervo CLI at once while the old resident core finishes the turns it holds
- Offer to restart the session host when its resident core still runs the Lervo CLI from before an upgrade
- Show tool line counts in the unit the call read, such as line ranges, images, and complete file totals, and never an invented zero.
- The sidebar reloads the team only when a conversation or a participant comes or goes, not on every refresh of the conversation list
