<!-- lervo-release package="@lervo/ade" version="0.22.1" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A menu moved inward at the window's side rises from its control's edge instead of its own corner.
- A view change keeps the reply card's glass: the card stays as one surface between conversations, and other glass rises and closes by its glass instead of fading with the view.
- Closing menus, sheets, and floating glass keep their glass to the last frame, leaving by their tint, blur, edge, and shadow instead of their opacity
- Every surface over the window takes its layer from stacking tokens, so a menu opened in a dialog stays over it and the order never rests on which surface mounted last.
- File paths keep their file name and shorten their folders, disabled buttons dim and stop lighting up, sheet titles and code blocks take their type roles, and every tint, scale, and filter comes from a token
- Footer failures show in red, first-run choices read in sentence case, sheet buttons take the regular weight, secondary buttons lose their outline, and a message nobody can tell the agent got folds instead of being cut
- Menus and mention suggestions stay inside the window: a long menu scrolls with faded edges, opens above its control when too little fits below, and the hire menu groups roles On the team and Other roles
- The conversation names what Lervo did when an agent runs lervo host check-slots status, cap, or acquire.
- The sidebar footer's notices sit under the list with no dividing line; the list's bottom fade ends where the footer starts.
