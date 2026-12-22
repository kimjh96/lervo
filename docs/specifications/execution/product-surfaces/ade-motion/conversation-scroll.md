# ADE conversation scroll

Status: `active`
As of: 2026-12-22

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list is built, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_ef44d94c).

## Decision

The conversation list follows the principle of the owner's reference chat list (`RoomMessageList.tsx`): a virtual list in a scroller laid out from its end (`column-reverse`), its index 0 the newest row. The list writes the scroll only for an action of the reader. Nothing else writes it: not a row that is measured or changes size, not a page that lands, and not a row that arrives. Where the reader stands after any of those is what the browser's layout from the end makes of it.

The owner discarded the earlier list and its scroll checks on 2026-12-22 (pli_ef44d94c, #1989 closed unmerged). Every earlier version kept the reader's line by writing the scroll: the virtualizer's size adjustments, a held window, a room kept for dropped rows, a row held under a pressed line, a virtualizer anchor, and checks that drove each of them. Each write covered a symptom, and the owner judged the result on the installed preview as jumping, flickering, and standing in the wrong place. The full record of those devices and their measurements is this file at f57b3e30d.

The list runs on `@tanstack/react-virtual` 3.13.12, the version the reference runs. Its virtualizer writes the scroll only when it attaches to the scroller, at offset 0, which is the end, and on an explicit `scrollToOffset`, `scrollToIndex`, or `scrollBy`, besides the size adjustment the list turns off. Later versions add an anchor that writes the scroll on its own (`anchorTo`, and a hold of each write after a wheel event from virtual-core 3.19.14), which is the kind of write this decision forbids, so the list does not take them and carries no patch.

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

Turning on WebKit's experimental `CSSScrollAnchoringEnabled` feature changed none of these numbers. Native anchoring is therefore not a mechanism the app can rely on, and the scroller keeps it off (`overflow-anchor: none`), as the reference does.

## The mechanism

- **The scroller** lays out from its end (`column-reverse`), so its scroll is 0 at the end and negative above it. The virtualizer reads the scroll's distance from the end (`observeElementOffset` through `distanceFromEnd`) and writes its negative (`scrollToFn`).
- **Rows above the reader** hold still by the layout: a row above the view that grows, is measured, or a page of earlier rows that lands moves nothing below it.
- **At the live end** the layout follows: the scroll stays 0 as a reply grows and a new row lands.
- **A row that changes size** writes nothing: `shouldAdjustScrollPositionOnItemSizeChange` returns false, so the virtualizer only records the new size.
- **Rows not measured yet** are estimated at 72 px (`ESTIMATED_ROW_PX`), except a row that shows nothing, which is estimated at its true 0 px, and are measured when they mount, to the fraction of a pixel the layout gives them, so the padding that stands for the rows not mounted is as tall as those rows were. A row shows nothing when its item is over or is a notice the view keeps silent (`showsNothing`), such as a reply repeated word for word.
- **Pages** load when the view comes within 1.5 viewports of either edge of the window (`PREFETCH_VIEWPORTS`), heard at each scroll. When the window changes, the list asks again only at the edge that grew, so a page that drops the other edge does not ask for it again at once (`grownEdges`).
- **The reader's actions** are the only writes: "Jump to latest" and a message the reader sends wait for the newest page and go to the end in the commit that shows it (`useJump`), and a question the reader asks to see is brought to the middle of the view (`scrollToIndex`, `Conversation`).
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store): the rows a stopped session saved, the recent window of a live session, and the live session's own pages. Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`), so nothing kept for one session reaches the other session's rows at the same ids. Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **A line the reader presses** stays where it was pressed. A tool line, a failed command's line, and a notice that opens put their details above the line, in the DOM as on screen, so the space that opens or closes moves only the rows above the line: measured in this Mac's WebKit, the pressed line moved 0 px in every frame, the rows above it moved by the details' height, and the rows below it moved 0 px, with no scroll write (Mira, pli_b7875f57). The caret points toward the line's end while closed and turns up toward the opened details (`DisclosureCaret`, `turn="end-up"`).

The list's layout stands on its boxes, never on a height React renders. The room under the newest row is `--dock-room` and the space between messages; the dock's own resize observer writes `--dock-room` to the style while the view follows the live end (`useDockRoom`), so the conversation's end sits on the dock in the frame the dock grew (motion audit 15). The earlier page's failure line stands in the flow above the rows, and the rows' padding is the room of the rows not mounted: what the virtualizer sums, less the two rooms as it counted them (`unmountedRoom`). Those two heights reach the virtualizer's offsets as ordinary updates after the frame (`useBoxHeight`).

## What still moves

These are limits of the decision, stated so a reader can test them. None is corrected by a scroll write.

1. Details taller than the room above the pressed line open past the view's top, so their start is out of view until the reader scrolls up to it. The line itself stays.
2. A row below the reader that grows moves the rows in view up by its growth, as the table shows: a reply streaming just below a reader who scrolled a little way up, or a tool line below them whose state changes. A row that arrives below a reader who reads back moves them the same way, by its estimate and then by its measure.
3. A row below the reader that is measured for the first time moves the rows in view by the difference between its height and its estimate. The list opens at its end and the reader reads up from there, so the rows below them were measured on the way; rows below a question the reader asked to see, and rows of a later page, were not.
4. A later page that lands below the reader moves the rows in view up by its height. A window has later pages in two cases: rows arrive while the reader reads back and the window already holds `MAX_WINDOW_ITEMS` (600), so it takes no more and says more exists later (`atLiveEnd`); or a reconnect's newest page no longer holds the window's last item, so the items between are not known yet (`applyLatest`). The reader meets the page only on reading down to the window's end.
5. A window whose width changes measures its rows again, which moves the view by the change of the rows below the reader.
6. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, while that session reopened as a new one, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
7. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end.

## Checks

No automated check judges the reader's scroll. The scroll checks that drove the earlier corrections were removed with them (pli_ef44d94c). The owner judges the list on the installed preview (rule_6521fb1a). `live-end.test.ts` checks the distance from the end and the live-end judgment, and `unmounted-room.test.ts` checks the rows' padding.
