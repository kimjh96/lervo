# ADE conversation scroll

Status: `active`
As of: 2026-12-22

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list keeps the reader's line, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_3350f6cc, pli_750bd8c7, pli_be4f02e3).

## Decision

The conversation list lays out from its top, in normal flow and reading order, and runs `@tanstack/react-virtual` 3.13.12, unpatched, as a forward virtual list: its index 0 is the first row it places (pli_be4f02e3). The scroller holds, in order, the room above the rows (the earlier page's failure line), the rows' box, as tall as the virtualizer's whole size, and the room under the newest row that the dock covers (`.endRoom`, the dock's height plus `space.20`). The room above the rows is the virtualizer's `scrollMargin`, read from its box. Scroll anchoring stays off on the scroller.

The list writes the scroll in three places only:

1. **At the live end**, to follow it (`useFollowEnd`). When the list's content or the scroller changes size, a view that stood at the end as last laid out is written to the new end. Whether it stood there is judged by the end and the scroll recorded when the reader last scrolled or the list last laid out, and by whether the window then shown reached the live end, never by the commit that brings the change: judged by the new window, a page that reached the live end landed under a reader resting at the end of the loaded rows and moved their row by its height (a498f3cf5). A scroll above the one laid out is the reader's step up, however short: judged by its distance from the end alone, a 2 px step up the view had not yet heard stayed within the end's 4 px and was written back down. A scroll event at the scroll laid out carries no step of the reader's: one that arrived after a row grew, with the scroll unchanged, recorded the grown end as laid out and stopped the follow (local runs of the margin scene, 2026-12-22).
2. **Once for each page that lands above the placed rows** (`useEarlierLanding`). Items that come before every placed row, the first window and each earlier page, are rendered out of sight first (`RowMeasurer`), the first window before the first paint and an earlier page 20 rows a frame after it (`MEASURED_ROWS_PER_FRAME`). Once all of them are measured they are placed at once, each at its measured height (`placedFrom`), and the view moves by how far the row that was first moved down, in the commit that places them.
3. **At a jump** the reader asks for: the jump to the latest, the first placement at the end, and a question's row.

The virtualizer keeps its default adjustment rule: a row that starts above the view's top and changes size from the height the virtualizer holds for it moves the scroll by that change. A row placed above the reader stands at its measured height, so this rule writes only for a row above the view that really changes size, such as a reply above the reader that still streams. That write is an exception to "one write per earlier page"; it is listed under "What still moves".

Between 2b987d5cd and 52937bf1d the list was laid out from its end (`column-reverse`), as the owner's reference chat list is, and carried corrections the reference does not have, which 52937bf1d removed. The owner judged 52937bf1d's preview unchanged: in this WebKit, a list laid out from its end moves the reader by everything that grows or lands below them (the table below), and the virtualizer's writes that compensate raced the reader's scroll. Laid out from its top, what grows or lands below the reader moves nothing they read, so the list needs no write for it (pli_701af515, pli_be4f02e3).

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

- **Rows below the reader** hold still by the layout: a reply that streams below them, a row an agent adds, and a later page that lands grow the list below the view and move nothing in it.
- **Rows above the reader** are placed measured. A page of earlier rows waits out of sight until every row of it is measured, then lands in one commit with one scroll write, so the rows in view stand where they stood. The list asks for no other earlier page while one is measured.
- **At the live end** the view follows: a growing reply and each new row are followed by one write to the new end in the frame they lay out in. A reader who scrolls more than 4 px up (`END_PX`) stops following. A bounce past the end counts as standing at the end (`distanceFromEnd`, pli_a0c2b645).
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store): the rows a stopped session saved, the recent window of a live session, and the live session's own pages. Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`), so nothing kept for one session reaches the other session's rows at the same ids. Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **The placed rows' box** takes its height from layout: the mounted rows at their laid-out heights, between the room the virtualizer counts for the rows not mounted above and below them (`PlacedRows`). A mounted row that grows or shrinks grows or shrinks the scroll in the same layout, before the virtualizer measures it. A box held at the virtualizer's total lagged a growing row by a measure, so the row overflowed into the room under it and the end's follow heard the growth a frame late: a line opened at the live end left the view 302 px short of the end in a local run of the CI scene that failed at 04f97b94c.
- **Rows placed below the reader unmeasured** are estimated at 72 px (`ESTIMATED_ROW_PX`), except a row that shows nothing, which is estimated at its true 0 px, and are measured when they mount. A row shows nothing when its item is over or is a notice the view keeps silent (`showsNothing`), such as a reply repeated word for word. Their estimate is below the reader, so its error moves nothing they read.
- **Every row is measured to the fraction of a pixel**, as it lays out (`rowHeight`), both out of sight before it is placed and once mounted. The virtualizer's own measure rounds to whole pixels, so the room it counted for rows not mounted strayed from the rows the browser lays out, and the reader's row strayed 1.2 px from the scroll in one step of a local run of the scroll scenes.
- **A line the reader presses** opens its details under it, as the sidebar's fold does: a tool line, a failed command's line, and a notice. The space moves only the rows below the line, so the line stays where it was pressed with no scroll write. At the live end the view follows the details as it follows a growing reply, so the line rises by the space they open. The caret points toward the line's end while closed and turns down toward the opened details (`DisclosureCaret`, `turn="end-down"`). The details above the line that 76dec7ccb introduced kept the line still only in a list laid out from its end (pli_2ca6971b).

## What still moves

These are limits of the decision, stated so a reader can test them:

1. A row above the view that changes size while mounted moves the scroll by the virtualizer's adjustment: one write per change, such as a reply above the reader that still streams. A row between the view's top and the reader's row that changes size moves the reader's row by that change, since nothing keeps it.
2. An item inserted into the window above the reader after the rows are placed, which a room's member can add between items already shown, is placed at once at its estimate and moves the rows below it.
3. A window whose width changes measures its mounted rows again; rows not mounted keep their old sizes until they mount, and the virtualizer's adjustment then moves the scroll for those above the view.
4. At the live end, opening a line's details below it is followed, so the line rises by the space they open.
5. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, while that session reopened as a new one, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
6. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end. Laid out from its top, the window could drop its newest items while the reader reads back, since they stand below the reader; it does not yet (pli_3245e595).
7. WebKit reported "ResizeObserver loop completed with undelivered notifications" as a page error in two scenes of the list laid out from its end, in 3 local runs, and in none of 15 runs with every `ResizeObserver` wrapped (pli_834807c9). Whether it recurs in this layout is unknown. The layout runner fails a scene on any page error, so a recurrence fails that scene in CI. To name its source then, also log deliveries without wrapping the callbacks (pli_89889aa9).
8. At the live end, the newest row's bottom rests up to half a pixel off the dock's edge either way: WebKit rounds the scroll's height to the nearest whole CSS pixel, so a list 4070.4531 px tall scrolls 4070 px and one 3964.5625 px tall scrolls 3965 px at 1x. The working line then stands between 19.5 px and 20.5 px under the newest row (19.55 px and 20.44 px in one local run). Moving the rows or the dock by the fraction would move what stays. Whether WebKit rounds to half pixels at 2x is unknown.

## Checks

`apps/ade/scripts/check-scroll.mjs` scrolls the reader through earlier and later pages, rows that land, and a failed jump, and judges the row the reader holds in every frame the browser paints, read at the end of the frame: a step fails when the row moves by more than the scroll, unless the view follows the live end, where the reply moves the rows by its growth (`layout-reader-frames.mjs`, `layout-reader-steps.mjs`). `layout-following.mjs` requires a line opened or closed at the live end to keep the end in view in every frame, and a row growing below the reader's middle row to leave that row where it stands. `layout-live-end.mjs` requires a reader in the end's margin to be written to the end as the newest row grows and to leave it by a 2 px move up. The scene scripts read the list's start at scroll 0 and its end at the bottom of the scroll range. A scene that judges the end's follow or the dock's room reads in a `ResizeObserver` of the list's content made after the view's, so it reads in the observer pass where the view follows, before the paint: the dock's own observer grows the room under the newest row, so the content's growth reaches observers in a second pass of the frame, and a read in the first pass saw the room at -3.7 px and -4.4 px in frames painted at 20.28 px and 19.64 px (2026-12-22).
