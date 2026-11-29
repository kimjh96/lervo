# Lervo ADE screen review

Status: `active`
As of: 2026-11-29

A pull request that changes what the Lervo ADE shows passes this review before it merges. The Experience Designer reviews it; the ADE Engineer prepares the evidence. The review applies the [craft rules](ade-craft.md), [ADE motion](ade-motion.md), and the [patterns and content](ade-design-patterns.md) to one change, so a change that passes its tests and CI but looks wrong does not reach the owner.

The owner set this gate on 2026-11-29, after a day of screen defects that tests and CI passed and the owner found in the running app: a sidebar row that changed height, a ring cut off while sub-conversations folded, an input card's attachments beside the field instead of above it, images pushed to a bubble's end, and signs that popped in without motion.

## Scope

- **Reviewed.** A change to what `apps/ade/src` renders: views, `ui/` components, stylesheets, tokens, message text, and the catalog.
- **Not reviewed.** A change to the Lervo core, the session host, or the ADE's model and ports alone, with no change on screen.

## Evidence

The pull request's Verification section carries the evidence. Each item names its state, its mode, and what it shows.

- **The real window.** Each state the change touches, before and after, in light and dark, captured from the ADE's real window. A development build opens in either mode with `LERVO_ADE_APPEARANCE` ([craft rules](ade-craft.md), 17).
- **The ADE's window only.** A capture holds the ADE's window alone, as `screencapture -l <window ID>` takes it on macOS. A capture of the whole screen is never taken, so no other app's window is recorded.
- **Motion, frame by frame.** A recording of each element that arrives, leaves, or changes in place, read frame by frame: it shows intermediate frames and never jumps in one.
- **Preferences.** The same states under `prefers-reduced-motion: reduce`, and, when the change touches a glass surface, under `prefers-reduced-transparency: reduce`.
- **When the real window cannot be captured.** The review records "Real window: unverified" with the blocker, such as a missing screen recording permission, and reviews every other item. A render in headless WebKit supports the review but never stands for the real window, and the approval names what it did not see.

## Checklist

### Layout

- [ ] A list row keeps one height with and without each sign it can carry (craft rules, 23).
- [ ] The parts at a row's end keep `space.6` between them and `space.8` from the label, measured from a ring's outer edge (craft rules, 24).
- [ ] No ring is clipped: at rest, while sub-conversations fold or unfold, or after (craft rules, 25).
- [ ] A chip of marks and names changes as one and draws no part over another at any width (craft rules, 26).
- [ ] An input card's attachments and its drop hint take the line above the field, in the stacked and the inline card.
- [ ] Inside the person's bubble, images, file chips, and text share one start line ([patterns](ade-design-patterns.md), "Content").
- [ ] Controls that sit together share one size, and a list's labels start at one edge (craft rules, 5).
- [ ] At the 160 px sidebar and at 200% zoom, marks and controls stay whole and titles truncate first; text 40% longer still fits.
- [ ] A motion wrapper the change adds keeps the layout of what it wraps ([ADE convention](../../../foundation/ade-convention.md), "Enforcement").

### Motion

- [ ] The review lists each element the change makes come, go, or change in place, with the [motion catalog](ade-motion.md) row that governs it.
- [ ] Each arrives over `enter` and leaves over `leave` on the fade easing, and its space opens and closes with it.
- [ ] A component that renders nothing in some state, or a part passed through a render prop, still fades: its `Presence` is checked by hand, since the lint rule does not see it yet.
- [ ] Content that lands after its place first painted, such as late participants, fades in instead of popping in (motion, principle 8).
- [ ] What stays on screen through the change neither fades nor moves (motion, principle 7).
- [ ] A glass surface keeps its glass from the first frame and rises from 0.98; it never fades in (craft rules, 14).
- [ ] Under reduced motion, nothing moves.

### Status and identity

- [ ] Status follows the [status pattern](ade-design-patterns.md): a working row ends with its agents' group in one breathing ring, a needs-you sign stays still, and the header never repeats a status.

### Copy

- [ ] Every string comes from the message catalog, in sentence case, with no ellipsis.
- [ ] A failure shows what failed, its code, and the next step, where it happened.

### Mechanical checks

- [ ] `pnpm ade:check` passes, with the motion check, the design value check, and the catalog coverage.
- [ ] A change to `src/ui/`, the tokens, or a screen's layout records the accessibility pass ([design system](ade-design-system.md), "Governance").

### Specification

- [ ] A new pattern, component, or exception joins its specification in the same pull request.
- [ ] Each defect the owner reported that the change touches has its own capture.

## Result

The review ends in one of three results on the pull request, each with the items it rests on:

- **Approved.** Every item passed on the real window.
- **Approved without the real window.** Every other item passed; "Real window: unverified" names the blocker and what was not seen.
- **Changes requested.** Each failed item names the state, the expected look by its rule, and what the capture shows instead, so the ADE Engineer can fix it without asking.
