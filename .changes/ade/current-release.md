<!-- lervo-release package="@lervo/ade" version="0.27.2" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A group of agent marks opens and closes the cut around a joining or leaving mark as that mark fades, instead of in one frame
- A history page a closed conversation read no longer lands in the conversation opened after it; only the open conversation writes what the view shows
- A history page read before a jump to the latest no longer joins the newest page; a page joins only at the edge it was read from
- A pinned or unpinned conversation now leaves its place and arrives at its new one instead of jumping, and the launch view and moved or unfolded rows end on their own fades even when the first frame comes late
- A place that empties and fills again, such as the project list in the sidebar, now opens its space smoothly every time instead of only the first time
- A sidebar row with four or more working agents shows two marks and a +N count in the third place, and its label names every agent
- A sidebar row's working agents' marks sit in the middle of their ring again instead of low in it
- Fades, folds and moves that start while the app is busy now play from their first frame every time, so conversation bubbles and views fade in fully on every arrival instead of appearing nearly opaque
- Jump to latest leaves once the view is live, even when it leaves while its fill moves under the pointer
- Keep the reader's place in the team room when a send retries, the room reconnects, or earlier pages land
- Remove the conversation's next-steps line, which showed steps as they stood at a turn's end; the session host no longer asks the core for them
- Remove the line under each finished turn, which showed only on the lead's turns and only after the turn's end
- Team room scroll stays smooth on wheel and trackpad: the conversation lays out from its end, so the browser keeps the reader's place and the list writes no scroll position while they scroll
- The sidebar row and the status line now share one decision on who works in the background
- The sidebar's stacked agent marks cut around each other with a smooth edge again instead of a jagged one
