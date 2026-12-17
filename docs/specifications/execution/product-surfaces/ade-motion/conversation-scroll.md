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
- **Rows below the reader** would move the view by their change. While the reader is away from the live end, the held window keeps them as they were (`useHeldWindow`, `heldWindow`): items that arrive and later pages wait until the reader rests at the end, and a reply streaming below the middle of the view waits with them (`ReaderHolds`). An item that changes in place still shows its change. The window they come from takes at most `MAX_WINDOW_ITEMS` (600) of what arrives, however much arrives while the reader is away: items past it wait in the session host's index for the later page they read down to, and a later page drops the window's oldest items, the far side from where they ask for it. A page answers for the conversation as the session host read the request, and the items that arrive meanwhile can land before it, so the window keeps the newest item it did not take and says more exists later until a later page brings that item. The earlier pages they read keep it at 600 too: an earlier page that takes the window past the bound drops its newest items, which wait in a later page as arrivals do (`beforePage`, pli_3245e595). Dropping the newest rows would move every row the reader holds, because they sit below them, so the held window keeps the dropped rows as owed (`heldWindow`) and the list keeps their measured height as room at the end (`laterRoom`); no scroll is written. A later page that brings them back takes that room again, and later pages load when the reader nears the top of that room, not the end. When the window changes, the list loads only at the edge that grew, so a page that drops the other edge does not ask for it again at once (`grownEdges`). Rows an earlier page shows over, such as notices that finished, stay finished in the reader's view (`itemsOver`), since the items that finished them may be the ones dropped. One limit stays: a reader who reaches the end of the room before the later page answers sees empty room until it lands, and the room closes when the reader rests at the end and the held window lets go (pli_e1334151, pli_3245e595). The check of a line opened while a later page lands read -100.25 px at e5c242c25, 76dec7ccb, and b4e7feecc, with no scroll write: it read the top of the line's row, which rises by the height of details that open above the line. It now reads the line and the bottom of its row (pli_3350f6cc).
- **Rows not measured yet** are measured while they stand above the reader. A row first measured below the reader moves their line by the difference between its height and its 72 px estimate, in either direction: the 24 strays in the failed checks at e5c242c25 moved the line by +43.8 px to -229.1 px beyond what the reader scrolled (Bora on pli_5897335c). The list therefore mounts, in the commit that shows them, every row above the view it has not measured, beside the view's own rows, with the room of the rows between them standing as a spacer (`rangeMeasuringAbove`, `roomAbove`): the rows of a window that opens at the end, of a page that lands above the reader, and of a window a reconnect brings. A reader who then drags the scroll bar or jumps past rows finds every row between them and the end measured. In CI at b4e7feecc both checks that failed on such strays pass (the failed latest move and the wheel after a drag); in this Mac's WebKit it is not yet measured.

  Mounting them costs time in the commit that shows the window, measured with `apps/ade/scripts/measure-list-mount.mjs` and `measure-room-scroll.mjs` in headless Playwright WebKit on this Mac, not in its WKWebView, at 76dec7ccb against 82b17a670, builds alternating, 1-minute load 8.8 at the start and 23.7 at the end (pli_3e9050bc). Opening a window of 100 items: commit p95 29.1 ms before and 42.2 ms after, first frame p95 45.5 ms and 60.1 ms, 14 rows at the commit in both (20 rounds). Opening the 600-item window a reconnect brings: commit p95 31.8 ms and 132.2 ms, first frame p95 46.6 ms and 151.6 ms, 14 and 101 rows at the commit (20 rounds). The newest page a reconnect brings: commit p95 3.5 ms and 3.7 ms (20 rounds). Earlier pages landing while the wheel reads: frame p95 18.5 ms and 18.6 ms, longest frame 63.5 ms and 76.2 ms, frames over 25 ms 10 and 19, no scroll write in either (medians of 5 rounds). Every first frame stays within the 300 ms switch target. In both builds the list's height still changes about 320 ms after a window opens (settled p95 334.8 ms and 334.6 ms for 100 items, 334.7 ms and 418.4 ms for 600). That change is the harness reply that streams at the end: `work()` in `apps/ade/harness/layout/earlier.tsx` grows row 0 by one paragraph about every 200 ms, the first such step after ten quiet frames is what `settledMs` records, and a per-frame probe of row heights (3 rounds per build and window size) saw only row 0 grow, by 36 to 37 px a step, with `scrollTop` at 0 throughout, so no row the reader holds moves (pli_da391fc0). In the 600-item window after the change, that first step lands at 384 to 450 ms instead of 316 to 350 ms; why it lands later was not measured.

- **A line the reader presses** stays where it was pressed. A tool line, a failed command's line, and a notice that opens put their details above the line, in the DOM as on screen, so the space that opens or closes moves only the rows above the line: measured in this Mac's WebKit, the pressed line moved 0 px in every frame, the rows above it moved by the details' height, and the rows below it moved 0 px, with no scroll write (Mira, pli_b7875f57). The caret points toward the line's end while closed and turns up toward the opened details (`DisclosureCaret`, `turn="end-up"`).

`virtualizer.shouldAdjustScrollPositionOnItemSizeChange` returns false, so the virtualizer adjusts nothing, and `scrollToFn` runs only for a jump.

## What still moves

These are limits of the decision, stated so a reader can test them:

1. Details taller than the room above the pressed line open past the view's top, so their start is out of view until the reader scrolls up to it. The line itself stays.
2. A row whose height changes after the list measured it above the reader, such as one whose content loads later, moves the view by that change once the reader stands above it. Before rows were measured above the reader, rows first measured below them moved the view after a drag of the scroll bar and after a jump to the latest whose newest page failed (20 of 1,297 and 199 of 867 steps in CI at e5c242c25).
3. A row below the reader that changes in place, such as a tool line whose state changes, moves the view by its change. A streaming reply is the exception, since it waits.
4. A window whose width changes measures its rows again, which moves the view by the rows below the reader.

## Checks

`apps/ade/scripts/check-scroll.mjs` counts the list's own scroll writes during the reader's scroll and fails on any (`layout-earlier.mjs`, `layout-landings.mjs`). Through `check-layout.mjs`, `layout-following.mjs` checks that an opened or closed line stays where it was pressed in every frame, within 1 px, at the live end and in the middle, that a reader's step during the opening stays whole, and that a line opened or closed at the live end keeps following.
