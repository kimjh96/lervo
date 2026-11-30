# Lervo ADE craft rules

Status: `active`
As of: 2026-11-29

This chapter of the [design system](ade-design-system.md) turns the finish the owner expects into rules that a change either meets or fails. The owner asked for it on 2026-11-26, after a project dialog, a menu, and first-run cards shipped as opaque panels outlined in lines, with buttons of different sizes, a location shown as a cut-off path, and motion that played unseen. The rules apply to every surface of the ADE, not only to menus and dialogs. The [visual language](ade-visual-language.md) holds the values, and [ADE motion](ade-motion.md) holds the motion. This chapter says how to combine them.

On 2026-11-29 the owner found five more defects in daily use: sidebar rows that grew with their working marks, a working ring cut off while a row folded, signs crowded at a row's end, an input card's attachments beside its text instead of above it, and a message's images held at its bubble's far edge. The principles already forbade most of them, but no rule named the layout they broke. Rules 23 to 28 name it, and the review checklist at the end lists what a pull request records.

## Surfaces

1. **Floating surfaces are glass.** A menu, popover, dialog, floating card, or floating button sits on `color.surface.floating` with the overlay blur (`glass.overlay.blur` and its saturation). Its edge is the light of `color.border.window`, and its depth is `shadow.window`. A floating surface is never an opaque fill outlined with `color.border.default`.
2. **Surfaces on the window glass are separated by fill and light, not by drawn boxes.** A card, choice, or field on the window uses a surface token with a faint inset edge of `color.border.subtle` and `shadow.raised`. An outline in `color.border.default` appears only where the window's own controls already use it, such as the start card. A focused field shows the accent edge.
3. **A modal blurs what is behind it.** Behind a dialog, the window blurs and a light veil of `glass.tint.color` covers it, as the image viewer does. A flat gray scrim alone is not used.
4. **Reduced transparency falls back.** Every glass surface switches to `color.surface.opaque` under `prefers-reduced-transparency: reduce`, with nothing else changed.

## Controls

5. **One group, one size.** Controls that sit together share one height, one corner, and one type. Text fields and buttons shaped like fields use `size.control.lg` and `radius.md`. The buttons of one row also share `layout.buttonMinWidth`. The rows of a list start their labels at one edge: an icon or mark sits centered in one leading column (`size.row.leading`), whatever its own size. One image at two sizes keeps one shape, so a mark's corner is about a quarter of its size (`radius.mark.*`).
6. **Primary and secondary differ only in fill.** The primary button is the accent fill with `color.on-accent` text. A secondary button is the hover surface, without an outline. Disabled buttons use `opacity.disabled`, never another shape.
7. **Actions are named, never guessed.** When a choice has several outcomes, each is a named action, such as "Open Folder", "Clone Repository", and "New Project". One field never decides between outcomes from what was typed, unless only one outcome is possible.
8. **Locations show the folder's name.** A folder is shown as the system's save panel shows it: a folder icon and the folder's own name, such as "Lervo", in one button that opens the system folder panel. The full path is its tooltip. A path is never shown cut off inside a sentence.
9. **Labels follow the platform.** Menu items and window titles are in title case, as macOS writes them. Other text is in sentence case. No label ends in an ellipsis ([ADE design patterns](ade-design-patterns.md), "Waiting"). Short text that wraps, such as a card's detail, wraps balanced, so no line holds a single word.

## Placement

10. **A menu hangs from its control.** A menu opens directly below the control that opened it, 4 px apart, aligned to its leading edge, and at least as wide as the control. As in a macOS menu, no item is chosen until the pointer or a key chooses one, except that a menu a key opened starts on its first item.
11. **A dialog is centered.** A dialog sits in the middle of the window. Nothing it covers shows half-hidden beside it.
12. **A small edit stays in place, and a creation gets a window.** A rename edits the name in its row. Adding something that needs fields opens a dialog. No panel floats across the boundary between the sidebar and the content.
13. **Nothing moves into place.** A view shows only once what it shows is known. A placeholder that later data replaces and shifts is not drawn: the start screen stays empty until the lists are known. An action that cannot work yet does not show: "New work" appears once a project exists.

## Motion

14. **Overlays keep their motion visible.** An overlay opens as [ADE motion](ade-motion.md)'s "Overlays" row says. WebKit draws no backdrop blur on an element whose opacity animates. An opening glass surface therefore keeps its glass from the first frame and rises from 0.98, its content fades, and the backdrop's blur eases in by its own radius. Closing, everything fades.
15. **The interface's own menu opens the interface's windows.** The system menu freezes the window for a moment after it closes, so a window it opened would play its motion unseen. A menu whose items open a dialog or another overlay is the interface's own (`ui/PopoverMenu`). The system menu stays for actions that open no overlay, such as a project's context menu.
16. **Space opens and closes.** What arrives or leaves moves the space around it ([ADE motion](ade-motion.md), principle 12).

## Verification

17. **Every visual change is checked in the real app.** The change runs in the ADE's real window and is captured state by state, in light and dark. A development build opens in either with `LERVO_ADE_APPEARANCE=light` or `dark`, which changes only its window, native material included; the system's appearance and compatibility settings are never changed for a check. Each motion is recorded and read frame by frame: an opening, closing, or arriving element shows its intermediate frames and never jumps in one frame. When a session cannot capture the real window, for example because the terminal lacks the Screen Recording permission, the pull request says so and records the change in the real components rendered in WebKit instead. The real-window check then stays open in the change's plan item until it is done in the installed build. A missing permission is reported, never waited on. A capture holds the ADE's window alone, taken by its window ID (`screencapture -l <window ID>` on macOS). It never holds the whole screen or another app's window. A capture serves the pull request's review. Before one enters the repository, the reviewer checks that it holds only the ADE window's content, with no other app and no secret or private conversation text.
18. **A mockup uses the real tokens and components.** A mockup is built from the token file and the shared components. A direction that cannot be built from them is not approved until they can express it.
19. **Mechanical rules are checked mechanically.** The motion check (`apps/ade/scripts/check-motion.mjs`) rejects an opening animation that fades an element with a backdrop blur, along with what it already rejects. The design value check rejects literal values.

## Status and identity

20. **A mark means its owner is named, speaks, or works.** A project's or agent's mark stands where the project or agent is named (the switcher, the agents list, a participants chip, the conversation's header) and where an agent speaks (the line that names a new speaker) or works (the working line). A row that is not the agent's own, such as a record line, carries no mark, so a mark never needs explaining. The one exception is a working conversation's row, which ends with the marks of the agents working in it (rule 21).
21. **Status stays quiet until it needs the person.** Work in progress shows on the thing itself, with as little as can be told apart: a working conversation's row ends with the marks of the agents working in it, at most three, overlapped in one group inside one thin breathing ring, and its title keeps the primary color. An agent's own mark wears the same ring. The owner could not tell a working row by a quieter, sweeping title alone (2026-11-29). Only what needs the person adds a sign, the still amber dot beside a conversation or project or an amber ring around an agent's mark. Finished work shows nothing.

## Changes

22. **A change shows at once.** A rename, a choice, a pause, or a removal the person makes shows in the interface before the core answers, and never shows the old value again while the core works. The interface lists again once the core answers; a refusal lists again too, which shows the thing as it was, and says why. A change that waits on a real effect the person must watch, such as stopping a session before removing a workspace, names its wait in place instead ([ADE design patterns](ade-design-patterns.md), "Waiting").

## Rows, chips, and bubbles

23. **A row keeps one height.** A list row is as tall as its label line and its padding, whatever signs it carries. Its signs and controls at the end sit in one group, centered on the row, that fits inside the row's padding box with a ring's outer edge counted. A sign that comes or goes changes the group's width, never the row's height. At every sidebar width down to `layout.sidebarMinWidth`, the title truncates first: the group keeps its whole width and stays inside the row's inline padding, so no mark or ring meets the sidebar's edge. On 2026-11-29 a narrowed sidebar cut a working mark at its edge.
24. **Signs at a row's end keep their distance.** Working marks, the needs-you dot, the pin, and the fold sit the signs' gap (`space.6`) apart, measured from a status ring's outer edge, and keep the row's gap from the label.
25. **Rings stay inside their part.** A status ring, like a focus ring in a row, fits inside the box of the part that wears it. Neither a resting row nor a row that is closing its space cuts it off.
26. **A chip of marks and names changes as one.** A participants chip is one place: its marks and its names change together, its width moves with the space it takes (rule 16), its names truncate before any mark shrinks, and no part draws over another at any width or during a crossfade. Every layer of a mark, its image or letter, the edge that parts it from its neighbor in a group, and its ring, shares one center and one corner, so no layer shows beside another. On 2026-11-29 the chip on the start card showed a gray disc offset behind one agent's mark.
27. **A bubble's content shares one start line.** In the person's message, images, file chips, and text start at the bubble's inline-start padding. The bubble sits at the column's end; its content never aligns to the bubble's end edge. On 2026-11-29 images kept at the end of a long message's wide bubble sat 288 px from its text.
28. **An input card's attachments take their own line.** In both card layouts, the attachment tray and the drop hint take the card's whole first line above the field, and start where the field's text starts. A wrapper that comes between the card and the tray, such as a motion place, carries the tray's sizing ([ADE convention](../../../foundation/ade-convention.md), "Enforcement").
29. **An input card's field scrolls to the card's edge.** Where the field meets the card's top or bottom edge, the card's padding there moves inside the field, and in a stacked card so does the gap above the actions, so text that scrolls reaches the edge or the actions, while the first and last lines keep the space they had and the card keeps its height. Over an attachment tray, the field's top meets the tray instead, and keeps its padding outside. On 2026-11-30 the owner found long text cut off short of the reply card's edges.

## Review checklist

A pull request that changes the interface under `apps/ade/src` (views, shared components, stylesheets, tokens, or the message catalog) records the following in its body. A change to the core alone records none of it.

- **Evidence.** Real-window captures before and after, light and dark, of every state it changes (rule 17); a frame-by-frame reading of each element that comes or goes; a capture under `prefers-reduced-motion: reduce`; and one under `prefers-reduced-transparency: reduce` if it changes a glass surface. If the real window could not be captured, the reason, the WebKit renders, and the open plan item that holds the real-window check. Every capture holds the ADE's window alone (`screencapture -l <window ID>`), never the whole screen or another app's window. A capture that enters the repository holds only the ADE window's content, with no secret or private conversation text.
- **Layout.** Row height with and without signs (rule 23), the signs' spacing (rule 24), rings whole at rest, while folding, and folded (rule 25), the participants chip (rule 26), a bubble's content (rule 27), and attachments in both card layouts (rule 28). The sidebar at its narrowest (`layout.sidebarMinWidth`), captured in the real window with a working row and a participants chip in view, and the window at 200% zoom keep marks, rings, and controls whole, and text 40% longer still fits.
- **Motion.** Each element the change shows only sometimes, with the catalog row of [ADE motion](ade-motion.md) that governs it; durations and easing from the tokens; space that opens and closes; nothing that stays on screen moves; data that arrives after the first frame fades in; glass that rises from 0.98 instead of fading.
- **Status and copy.** Status as the [Status pattern](ade-design-patterns.md) says and never twice; text from the message catalog, in sentence case, without a trailing ellipsis; a failure with its code and next step.
- **Checks.** The `pnpm ade:check` result and the accessibility pass the [design system](ade-design-system.md) "Governance" section names.
- **Specification.** A new pattern or exception adds its row to the specification in the same pull request.
- **Owner reports.** For a defect the owner reported, the capture of that exact case.
