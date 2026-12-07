<!-- lervo-release package="@lervo/ade" version="0.26.2" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A conversation shows a quiet line when an agent reads or sets how the owner's rules are enforced with lervo knowledge rules enforcement, or reads a day's report with lervo knowledge rules report.
- A file chip reads aloud as the words it shows, and an attached file in a narrow window narrows with its name ending in an ellipsis instead of running past the edge
- A Lervo tool line keeps its sentence on one line: a help lookup no longer breaks before its command with the row's width free.
- A name an agent wrote in any message of its turn shows the work it went with or the red mark, not only a name in the turn's last message
- A resumed conversation keeps Lervo's own lines, such as the work a mention went with, when its index is rebuilt from the provider's transcript.
- After a CLI upgrade, the diagnostics log records the swap to the new core and how many turns still hold the old one, so an old core that drains is no longer mistaken for one left behind.
- Menus, popovers, Jump to latest, and the floating cards read as one sheet of glass, showing what lies behind them softly with no line around the edge, while the window behind a dialog stays strongly blurred.
- Rows of folded rooms no longer end in a count such as +2 after three agents' marks; folding a room only folds it.
- The shared components and design tokens moved into the workspace packages `@lervo/ui` and `@lervo/design-tokens`; nothing on screen changes.
- The status line above the reply card replaces the working line: one sentence of clauses on one clock, one glass list, and a routed reply that keeps Sending your message until its agent works
- The status line finishes a change it started when newer records bring back the words it just faded, so no word blinks on a slow host
- When another agent starts working right after one agent's tool steps, its name line keeps the same room above it as every other change of speaker, instead of sitting close as if one agent ran both.
