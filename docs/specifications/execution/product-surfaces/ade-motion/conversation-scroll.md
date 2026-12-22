# ADE conversation scroll

Status: `active`
As of: 2026-12-22

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list is built, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_ef44d94c, pli_50a93aec).

## Decision

The conversation list is a virtual list in reading order from the top, and the virtualizer's own chat settings keep the reader's place: `anchorTo: "end"`, `followOnAppend`, and `scrollEndThreshold`. The interface adds no correction of its own. Besides the virtualizer, the scroll is written for a reader's action and when the view's height changes at the live end (`useEndInView`).

The list before this one, merged as #2001, was laid out from its end (`column-reverse`) and turned the virtualizer's place keeping off. The owner rejected its preview (`a9369d69c`) on 2026-12-22: it still jumped, while the reference chat list they had given (`RoomMessageList.tsx`) did not when they tried it. That list had been described as the same as the reference without a comparison of the settings. The reference leaves the virtualizer's place keeping on. "Do not correct" ruled out the interface's own added code, not the library's default behavior (pli_50a93aec).

The owner accepted the preview of this list (`f21b27c01`) on 2026-12-22. It merged in #2013 as `25b5a930b` and first shipped in ADE 0.27.12 (`2b7767fa0`), installed the same day. The owner has not yet judged the installed app, so whether it holds in daily use is unknown.

The list runs on `@tanstack/react-virtual` 3.15.4 (virtual-core 3.22.2), whose `anchorTo` and `followOnAppend` the earlier 3.13.12 did not have. The interface carries no patch of it.

## What the installed WebKit does

Measured in a hidden `WKWebView` on macOS 26.5.1, driven by trackpad wheel events, over the last 2,000 items of a real conversation. A picture of each painted frame was compared with where the wheel put it. The test page mounts the app's `Conversation`; it is not the installed app.

1. **A scroller laid out from its end paints a frame displaced by any change of its height during a scroll.** A virtual list's height changes each time a row is first measured, so reading up jumped again and again. The top-down list does not have this cause.
2. **A large correction can blank the view.** After a wheel event the virtualizer holds its corrections until 150 ms pass without another, then writes them at once. When a new swipe starts on that write, WebKit continues for 1 to 3 frames from the old place, where no row is mounted. Tool lines are 25 to 28 px tall and were estimated at 72 px, so the held amount reached about 3,300 px. Rows are now estimated by kind and text (`estimatedRowHeight`), which leaves little to correct.

WebKit has scroll anchoring only as an experimental feature that is off by default, so the scroller keeps it off (`overflow-anchor: none`) and no check depends on it.

| List, estimates                | Swipes                          | Wrong-way moves  | Frames with a blank over 100 px |
| ------------------------------ | ------------------------------- | ---------------- | ------------------------------- |
| Top-down, 72 px                | 8 ordinary runs                 | up to -284 px    | 2 to 4 in 4 of the 8 runs       |
| Top-down, by kind and text     | 3 runs: quiet, growing, slow    | 0                | 0                               |
| The same, pages of 100         | 2 runs of 7 back-to-back swipes | 0 and 1 (-15 px) | 1 and 1                         |
| The same, 30 at the very start | 2 runs of 7 back-to-back swipes | 2 and 1 (to -15) | 3 and 0                         |

## The mechanism

- **Order.** Index 0 is the oldest row of the window. The mounted rows lie in one flow, moved to where the first of them starts, inside a box as tall as every row.
- **Above the reader**, a row that is measured or an earlier page that lands is kept from moving the row being read by the virtualizer (`anchorTo: "end"`).
- **At the live end**, within 4 px of it (`END_PX`), the virtualizer follows a row that grows and a row that arrives. The room the dock covers belongs to the last row (`data-bottom`), so a dock that grows is followed the same way (`useDockRoom`).
- **Below the reader**, a row that grows, is measured, or arrives moves nothing in view, because the layout runs from the top.
- **A view that is resized** at the live end stays there: the browser keeps the view's top, so the list goes to the end in the frame of the resize (`useEndInView`).
- **Pages** load when the view comes within 1.5 viewports of either edge of the window (`PREFETCH_VIEWPORTS`). The distance is read from the virtualizer's offset, since the element lags it while a correction is held; read from the element, one page asked for the next. When the window changes, the list asks again only at the edge that grew (`grownEdges`).
- **The ends do not bounce** (`overscroll-behavior: none`): a bounce refused the scroll written as an earlier page landed.
- **The reader's actions**: "Jump to latest" and a message the reader sends wait for the newest page and go to the end in the commit that shows it (`useJump`), and a question the reader asks to see is brought to the middle of the view.
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store). Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`). Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **A line the reader presses** opens its details under it. Away from the live end, the line keeps its place. At the live end, the list follows the end, so the details come into view above the dock and the line rises by their height.

## What still moves

These are limits, stated so a reader can test them. None has a correction of the interface's own.

1. A swipe that starts just as a landed page's correction is written can show 1 to 3 blank frames (the last two rows of the table). Loading at the very start, pages of 30, a wider overscan, `scrollBy`, and a wheel listener that is not passive did not remove it. Pauses between swipes made it rarer: none in one run, one spell of 3 frames in the other.
2. A line opened or closed at the live end moves by its details' height, 98 px in the measured case. Kept in place, its details would open behind the dock.
3. A row taller or shorter than its estimate still leaves a small correction when it is first measured above the reader.
4. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
5. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end.

## Checks

No automated check judges the reader's scroll. The owner judges the list on the installed preview (rule_6521fb1a). `live-end.test.ts` checks the distance from the end and the live-end judgment, and `row-estimate.test.ts` checks the estimates.
