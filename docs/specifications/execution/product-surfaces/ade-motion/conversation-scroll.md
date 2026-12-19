# ADE conversation scroll

Status: `active`
As of: 2026-12-19

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list keeps the reader's line, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_3350f6cc, pli_750bd8c7).

## Decision

The conversation list is the owner's reference chat list (`RoomMessageList.tsx` at 2b987d5cd): a stock `useVirtualizer` in a scroller laid out from its end (`column-reverse`), with the virtualizer's default size adjustments. Rows above the reader hold still by the layout. A row below the reader that is measured or changes size is kept by the virtualizer's own adjustment, which writes the scroll by the change. The list adds no device of its own to keep the reader's line: no held window, no room kept for dropped rows, no rows measured ahead of the view, and no render forced by a scroll. Those devices, added after #1701, covered the cause instead of removing it, and the owner judged the jump back on the installed 0.27.8 and forbade further correction logic (2026-12-19; pli_50f4ddd6, pli_750bd8c7).

## What the earlier decision removed

This Mac's WebKit has no scroll anchoring, so the list kept the reader's line by writing the scroll itself: the virtualizer's size adjustments, written through the list's own `scrollBy`, and a held row that followed a line the reader pressed open. Each write was taken from where the view stood when it ran, so a write that landed during the reader's wheel or momentum scroll moved them off the line they read. Two later changes multiplied the writes: the list mounted up to 48 unmeasured rows below the view at each rest, and each measure brought a write; and the list counted the scroll event of its own write as a rest, so one write led to the next. The owner judged preview 04cceb846 worse than 6f982b020 for this (2026-12-17). Removing the writes removes the cause; tuning when they run would not. That decision then kept rows below the reader with the devices above, which the reference does not have; this decision removes them and keeps the virtualizer's adjustment, written with the sign the reversed list needs (below).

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
- **Rows below the reader** would move the view by their change, since the layout keeps the end. The virtualizer adjusts the scroll by each such change it measures, on a row's first measure and on every later one, when the row's edge nearest the end stands below the view's bottom edge, whichever way the reader scrolls (`movesWithRowsBelow`, set on the virtualizer as `shouldAdjustScrollPositionOnItemSizeChange`). The virtualizer's default adjusts a row measured again only when it lies wholly before that offset and the reader is not scrolling toward the list's end, a rule for lists that grow toward their end (TanStack Virtual #1218). Counted from the end, that default skipped a row spanning the view's bottom edge and every row below the reader while they scrolled down, and each skipped change moved the rows in view by the change (pli_750bd8c7: a row that grew from 104 to 191 px while the reader scrolled down moved the row they held 147.2 px). A row an agent adds at the live end while the reader is away is not counted by the virtualizer, since only measures are adjusted: the list estimates such a row at 0 px until it is measured, so its arrival moves nothing and its measure is adjusted like any other (`landedBelow`, from the reference's baseline at 2b987d5cd). The window keeps every earlier page the reader reads while they are away from the live end, so nothing dropped below them moves their rows; it drops its oldest items down to `MAX_WINDOW_ITEMS` (600) once they stand at the live end again (`beforePage`, `applyReaderAtLiveEnd`). When the window changes, the list loads only at the edge that grew, so a page that drops the other edge does not ask for it again at once (`grownEdges`). Rows an earlier page shows over, such as notices that finished, stay finished in the reader's view (`itemsOver`).
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store): the rows a stopped session saved, the recent window of a live session, and the live session's own pages. Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`), so nothing kept for one session reaches the other session's rows at the same ids. Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **Rows not measured yet** are estimated at 72 px (`ESTIMATED_ROW_PX`) and measured when they mount, to the fraction of a pixel the layout gives them (`measuredExactly`). The virtualizer's default measure rounds each row to a whole pixel, and the rounding is adjusted as if it were a change: a tool line is 26.203125 px tall in WebKit, so eight tool lines that landed below the reader moved their row 1.625 px (pli_750bd8c7). A row first measured below the reader is adjusted by the difference between its height and its estimate, as above. From 76dec7ccb until this decision the list instead mounted every unmeasured row above the view in the commit that showed it (`rangeMeasuringAbove`); its mount cost, measured with `apps/ade/scripts/measure-list-mount.mjs`, is recorded in this file's history at that revision (pli_3e9050bc).

- **A line the reader presses** stays where it was pressed. A tool line, a failed command's line, and a notice that opens put their details above the line, in the DOM as on screen, so the space that opens or closes moves only the rows above the line: measured in this Mac's WebKit, the pressed line moved 0 px in every frame, the rows above it moved by the details' height, and the rows below it moved 0 px, with no scroll write (Mira, pli_b7875f57). The caret points toward the line's end while closed and turns up toward the opened details (`DisclosureCaret`, `turn="end-up"`).

The virtualizer passes `scrollToFn` the target offset and its adjustment apart, and `elementScroll` writes their sum. A list counted from its end writes `-(offset + adjustments)`. The reference writes `elementScroll(offset * -1, options)`, which negates the offset but not the adjustment, so each adjustment moved the view by its change in the wrong direction, off the reader's line by twice the change; this list writes the correct sign. `observeElementOffset` reports how far the view stands above the end (`distanceFromEnd`), so a bounce past the newest end counts as the end. Apart from adjustments, `scrollToFn` runs only for a jump: the jump to the latest and a question's row.

## What still moves

These are limits of the decision, stated so a reader can test them:

1. Details taller than the room above the pressed line open past the view's top, so their start is out of view until the reader scrolls up to it. The line itself stays.
2. The virtualizer writes the scroll for each row below the reader that is measured or changes size, including while the reader scrolls. Such a write is computed from the offset the virtualizer last read, so a write that lands inside the reader's wheel or momentum scroll can move them off their line, the risk the earlier decision removed (pli_3350f6cc). The owner judges it in the installed app.
3. A row below the view, or spanning its bottom edge, that changes in place, such as a streaming reply or a tool line whose state changes, is kept by an adjustment per measure, so each step of a reply streaming there is a scroll write, with the risk of item 2. Under the virtualizer's default rule a reply spanning the edge was not adjusted and moved every row in view up by its growth, 36.6 px per streamed line in headless WebKit (Orin on #1876 at 8f6b45428); the reference list behaves that way. With `movesWithRowsBelow` that reply is adjusted like any row below the reader; how far it moves the rows in view under the new rule has not been measured again and is unknown. The held window kept this reply from growing below the reader's middle (pli_627f6466), and this decision removes it.
4. A window whose width changes measures its rows again, which moves the view by the rows below the reader.
5. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, while that session reopened as a new one, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
6. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end. Keeping the bound while they read back needed the room of the dropped rows kept at the end (`laterRoom`), which this decision removes (pli_3245e595).

## Checks

`apps/ade/scripts/check-scroll.mjs` counts the list's own scroll writes during the reader's scroll and fails on any (`layout-earlier.mjs`, `layout-landings.mjs`). Through `check-layout.mjs`, `layout-following.mjs` checks that an opened or closed line stays where it was pressed in every frame, within 1 px, at the live end and in the middle, that a reader's step during the opening stays whole, and that a line opened or closed at the live end keeps following.
