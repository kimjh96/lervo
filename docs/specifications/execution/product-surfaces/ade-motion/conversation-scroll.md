# ADE conversation scroll

Status: `active`
As of: 2026-12-17

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list keeps the reader's line without writing the scroll, what was measured in the installed app's WebKit to choose that, and what the choice leaves moving (pli_3350f6cc).

## Decision

The conversation list writes no scroll position for a row that changes size, lands, or leaves. The only scroll it writes is a jump the reader asks for: the jump to the latest and a question's row. The layout keeps the reader's line for every change above them, and the held window keeps the rows below them as they were while they read back.

## The cause this removes

This Mac's WebKit has no scroll anchoring, so the list kept the reader's line by writing the scroll itself: the virtualizer's size adjustments, written through the list's own `scrollBy`, and a held row that followed a line the reader pressed open. Each write was taken from where the view stood when it ran, so a write that landed during the reader's wheel or momentum scroll moved them off the line they read. Two later changes multiplied the writes: the list mounted up to 48 unmeasured rows below the view at each rest, and each measure brought a write; and the list counted the scroll event of its own write as a rest, so one write led to the next. The owner judged preview 04cceb846 worse than 6f982b020 for this (2026-12-17). Removing the writes removes the cause; tuning when they run would not.

## What the installed WebKit does

Measured with an offscreen `WKWebView` on WebKit 605.1.15, macOS 26 (Darwin 25.5), the WebKit the installed app runs. Each case grows or inserts 100 px and reads how far a reference row in view moved, in px; negative is up.

| Case                                                | Normal flow | `column-reverse` |
| --------------------------------------------------- | ----------: | ---------------: |
| `CSS.supports("overflow-anchor", "auto")`           |       false |            false |
| A row above the view grows (older rows in reverse)  |        +100 |                0 |
| A row is inserted above the view                    |        +100 |              n/a |
| A row below the view grows (newer rows in reverse)  |           0 |             -100 |
| The newest row is inserted below the view           |         n/a |             -100 |
| The reference row itself grows                      |           0 |             -100 |
| At the end, a newest row is inserted: distance kept |         n/a |                0 |

Turning on WebKit's experimental `CSSScrollAnchoringEnabled` feature changed none of these numbers. Native anchoring is therefore not a mechanism the app can rely on, and the checks keep it off on the scroller so they cannot pass on it.

## The mechanism

- **Rows above the reader** hold still by the layout. The scroller lays out from its end (`column-reverse`), so a row above the view that grows, is measured, or a page of earlier rows that lands moves nothing below it.
- **At the live end** the layout follows: the scroll stays 0 as a reply grows and a new row lands.
- **Rows below the reader** would move the view by their change. While the reader is away from the live end, the held window keeps them as they were (`useHeldWindow`, `heldWindow`): items that arrive and later pages wait until the reader rests at the end, and a reply streaming below the middle of the view waits with them (`ReaderHolds`). An item that changes in place still shows its change.
- **A line the reader presses** stays where it was pressed. A tool line, a failed command's line, and a notice that opens put their details above the line, in the DOM as on screen, so the space that opens or closes moves only the rows above the line: measured in this Mac's WebKit, the pressed line moved 0 px in every frame, the rows above it moved by the details' height, and the rows below it moved 0 px, with no scroll write (Mira, pli_b7875f57). The caret points toward the line's end while closed and turns up toward the opened details (`DisclosureCaret`, `turn="end-up"`).

`virtualizer.shouldAdjustScrollPositionOnItemSizeChange` returns false, so the virtualizer adjusts nothing, and `scrollToFn` runs only for a jump.

## What still moves

These are limits of the decision, stated so a reader can test them:

1. Details taller than the room above the pressed line open past the view's top, so their start is out of view until the reader scrolls up to it. The line itself stays.
2. After a jump to a question's row, the rows below it that the reader has not passed are unmeasured; reading down, each one moves the view by the difference between its estimate and its height as it mounts.
3. A row below the reader that changes in place, such as a tool line whose state changes, moves the view by its change. A streaming reply is the exception, since it waits.
4. A window whose width changes measures its rows again, which moves the view by the rows below the reader.

## Checks

`apps/ade/scripts/check-layout.mjs` counts the list's own scroll writes during the reader's scroll and fails on any (`layout-earlier.mjs`, `layout-landings.mjs`). `layout-following.mjs` checks that an opened or closed line stays where it was pressed in every frame, within 1 px, at the live end and in the middle, that a reader's step during the opening stays whole, and that a line opened or closed at the live end keeps following.
