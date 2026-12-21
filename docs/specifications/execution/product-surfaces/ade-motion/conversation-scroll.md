# ADE conversation scroll

Status: `active`
As of: 2026-12-21

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list keeps the reader's line, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_3350f6cc, pli_750bd8c7).

## Decision

The conversation list is the owner's reference chat list, `RoomMessageList.tsx`, laid out as it lays out its own and run on the library version it runs on (`@tanstack/react-virtual` 3.13.12, unpatched). A scroller laid out from its end (`column-reverse`) holds a box as tall as the virtualizer's whole size; the mounted rows stand at that box's end, lifted by where the newest mounted row starts (`paddingBlockEnd`), and the room above them stands for the earlier rows not mounted. The virtualizer runs with its defaults. Only its offset is turned around: it reads the scroll's distance from the end and writes the negative of the offset it asks for (`observeElementOffset`, `scrollToFn`), as the reference does by overriding `getScrollOffset`; in 3.13.12 the two differ only in `scrollDirection`, which nothing reads. The list adds no scroll correction of its own (pli_701af515).

Between 2b987d5cd, the first port of the reference, and this decision, the list carried corrections the reference does not have: a pressed row's hold (`keepsReader`), rows landing below estimated at 0 px (`landedBelow`), its own adjustment rule (`movesWithRow`), relative whole-pixel writes (`writesTheChange`, `scrollStand`), measures to the fraction of a pixel (`measuredExactly`), padding taken from boxes in the flow (`unmountedRoom`), renders after the frame (`useFlushSync: false`), the virtualizer's end anchor (`anchorTo`, `scrollEndThreshold`), the window judged by the commit before (`useShownLater`), and a patch of virtual-core 3.19.11. Each covered a symptom instead of removing a cause, and the owner judged the jump back in the installed app with them in place (pli_50f4ddd6, pli_a8ba8d5f). They are removed. Where the reference itself moves a row the reader holds, that is brought to the owner as found, not corrected (pli_701af515).

The room under the newest row, which the dock covers, is the virtualizer's start padding, as the reference's 24 px is; it is measured from `.endRoom`, a box that takes no room in the flow. The earlier page's failure line stands in the flow above the list's box, outside the virtualizer's size, so its height moves no row in view.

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
- **Rows below the reader** move the view by their change, since the layout keeps the end. The virtualizer adjusts the scroll by a change of a row whose start stands before its offset (its default rule), writing through `scrollToFn`.
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store): the rows a stopped session saved, the recent window of a live session, and the live session's own pages. Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`), so nothing kept for one session reaches the other session's rows at the same ids. Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **Rows not measured yet** are estimated at 72 px (`ESTIMATED_ROW_PX`), except a row that shows nothing, which is estimated at its true 0 px, and are measured when they mount with the virtualizer's own measure. A row shows nothing when its item is over or is a notice the view keeps silent (`showsNothing`), such as a reply repeated word for word.

- **A line the reader presses** stays where it was pressed. A tool line, a failed command's line, and a notice that opens put their details above the line, in the DOM as on screen, so the space that opens or closes moves only the rows above the line: measured in this Mac's WebKit, the pressed line moved 0 px in every frame, the rows above it moved by the details' height, and the rows below it moved 0 px, with no scroll write (Mira, pli_b7875f57). The caret points toward the line's end while closed and turns up toward the opened details (`DisclosureCaret`, `turn="end-up"`).

## What still moves

These are limits of the decision, stated so a reader can test them:

1. Details taller than the room above the pressed line open past the view's top, so their start is out of view until the reader scrolls up to it. The line itself stays.
2. A row an agent adds below a reader away from the live end moves the rows they read up by its height. The virtualizer adjusts the scroll only for a change of size, not for a change in its count, and this WebKit has no scroll anchoring (the table above). In the scene that scrolls up through earlier pages and down through later ones, rows moved by 90.3 px at a step where an agent's rows arrived below the reader (step 25 of 1,370, one local run at pli_701af515's first build).
3. A row below the reader that grows, such as the agent's streaming reply, moves the rows they read up by its growth when its start stands above the view's bottom edge less the room under the newest row, since the virtualizer adjusts only a row whose start stands before its offset. In the same run, a reader 60 to 1,337 px above the end saw rows move 10.4 to 40.6 px at such steps. A later page that lands below a reader resting at the end of the loaded rows moved the row they rested on out of the mounted range in both landing scenes. How these show in the installed app is the owner's judgment.
4. A window whose width changes measures its rows again, which moves the view by the rows below the reader.
5. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, while that session reopened as a new one, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
6. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end. Keeping the bound while they read back needed the room of the dropped rows kept at the end (`laterRoom`), which this decision removes (pli_3245e595).
7. WebKit reported "ResizeObserver loop completed with undelivered notifications" as a page error in the scene where a later page lands while a line the reader opened moves, in 2 of 2 local runs at d797fb55d without added page load, and in one more local run of that scene before e50b2acb5. CI run 50491316740 at d797fb55d reported none. Its source in the list or the scene is unknown: no later run reproduced it, in 4 local runs on this Mac: that scene at a498f3cf5 once plain and once with every `ResizeObserver` wrapped to record each callback and its targets, wrapped once more with the list at d797fb55d, and the settled-line scene wrapped once at a498f3cf5. It recurred at 828ff88f6 in the scene where the reader scrolls up through earlier pages and down through later ones, in 1 of 5 local runs. It did not recur in 3 runs with every `ResizeObserver` wrapped, nor in 8 more wrapped runs of that scene at 828ff88f6 without added page load (157.2 to 183.1 s each), so its source is still unknown (pli_834807c9). The layout runner fails a scene on any page error, so a recurrence fails that scene in CI. To name its source then, wrap `ResizeObserver` before the page loads and read the first deliveries after the error: they are the notifications the loop left undelivered (pli_89889aa9).

## Checks

`apps/ade/scripts/check-scroll.mjs` scrolls the reader through earlier and later pages, rows that land, and a failed jump, and judges the row the reader holds in every frame the browser paints, read at the end of the frame: a step fails when the row moves by more than the scroll (`layout-reader-frames.mjs`, `layout-reader-steps.mjs`). On the reference layout it fails 11 of its 18 scenes in one local run on this Mac (WebKit, `node scripts/check-scroll.mjs`): every scene where rows change or land below a reader away from the live end, and both dock-room scenes, where the room under the newest row reaches the virtualizer a render after the dock grew. The checks are kept as they are, so they show what the owner's symptom is on the reference, and the decision on it is the owner's (pli_701af515).
