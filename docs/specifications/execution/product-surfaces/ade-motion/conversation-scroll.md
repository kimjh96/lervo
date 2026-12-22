# ADE conversation scroll

Status: `active`
As of: 2026-12-22

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list is built, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_ef44d94c, pli_50a93aec).

## Decision

The conversation list is a virtual list in reading order from the top, and the virtualizer's own chat settings keep the reader's place: `anchorTo: "end"` and `scrollEndThreshold`. The interface adds no correction of its own. Besides the virtualizer, the scroll is written for a reader's action, and to go to the end when the rows, the view's height, or the dock's room change while the view stands at the live end (`useEndInView`). The list no longer uses the virtualizer's `followOnAppend`, which knows only a new last row (pli_108b245e).

The list before this one, merged as #2001, was laid out from its end (`column-reverse`) and turned the virtualizer's place keeping off. The owner rejected its preview (`a9369d69c`) on 2026-12-22: it still jumped, while the reference chat list they had given (`RoomMessageList.tsx`) did not when they tried it. That list had been described as the same as the reference without a comparison of the settings. The reference leaves the virtualizer's place keeping on. "Do not correct" ruled out the interface's own added code, not the library's default behavior (pli_50a93aec).

The owner accepted the preview of this list (`f21b27c01`) on 2026-12-22. It merged in #2013 as `25b5a930b` and first shipped in ADE 0.27.12 (`2b7767fa0`), installed the same day. The owner rejected the installed app the same day: each time a message arrived, the view twitched upward ("스크롤 또 왜 망가졌냐. 메시지 새로 올라올때마다 위로 움찔거리잖아", pli_fccd7b72). The scroll code is the same in the accepted preview and in 0.27.12. The preview had been judged by reading up, and nothing had measured what arrives at the live end. [What arrives at the live end](#what-arrives-at-the-live-end) names the cause. The owner accepted the preview of the fix (`1d97306ec`) on 2026-12-22 (pli_24a68018). The list's code changed after that, for causes 3 to 10 there, so that acceptance does not cover the code as it stands and the owner judges it again (pli_04bf1b4c).

The list runs on `@tanstack/react-virtual` 3.15.4 (virtual-core 3.22.2), whose `anchorTo` the earlier 3.13.12 did not have. The interface carries no patch of it.

## What the installed WebKit does

Measured in a hidden `WKWebView` on macOS 26.5.1, driven by trackpad wheel events, over the last 2,000 items of a real conversation. A picture of each painted frame was compared with where the wheel put it. The test page mounts the app's `Conversation`; it is not the installed app.

1. **A scroller laid out from its end paints a frame displaced by any change of its height during a scroll.** A virtual list's height changes each time a row is first measured, so reading up jumped again and again. The top-down list does not have this cause.
2. **A large correction can blank the view.** After a wheel event the virtualizer holds its corrections until 150 ms pass without another, then writes them at once. When a new swipe starts on that write, WebKit continues for 1 to 3 frames from the old place, where no row is mounted. Tool lines are 25 to 28 px tall and were estimated at 72 px, so the held amount reached about 3,300 px. Rows are now estimated by kind, by the lines their text wraps to, and by the room above them (`rowEstimate`), which leaves little to correct.

WebKit has scroll anchoring only as an experimental feature that is off by default, so the scroller keeps it off (`overflow-anchor: none`) and no check depends on it.

| List, estimates                | Swipes                          | Wrong-way moves  | Frames with a blank over 100 px |
| ------------------------------ | ------------------------------- | ---------------- | ------------------------------- |
| Top-down, 72 px                | 8 ordinary runs                 | up to -284 px    | 2 to 4 in 4 of the 8 runs       |
| Top-down, by kind and text     | 3 runs: quiet, growing, slow    | 0                | 0                               |
| The same, pages of 100         | 2 runs of 7 back-to-back swipes | 0 and 1 (-15 px) | 1 and 1                         |
| The same, 30 at the very start | 2 runs of 7 back-to-back swipes | 2 and 1 (to -15) | 3 and 0                         |

## What arrives at the live end

Measured on 2026-12-22 in the same kind of hidden `WKWebView`, on a page that mounts the app's `Conversation` with 900 made-up rows and a 140 px dock. It is not the installed app. Two causes moved the rows already in view:

1. **The dock's room moved from row to row.** The room the dock covers belonged to the last row. When a row arrived, the old last row and the new one both counted that room until the old one was measured again, so the view went up to 156 px too far and came back.
2. **The arriving row's rise made the content taller.** A row rises 4 px as it fades in. At the very end of the content, those 4 px lengthened the scroll area, and the rows dropped back when the rise ended.

A row now holds only the room above it, which is known when it mounts, so no row changes height because another arrives. The dock's room is the list's own end padding, and the rise stays inside it.

| What arrives                                  | Downward moves before (largest) | After |
| --------------------------------------------- | ------------------------------- | ----- |
| A reply                                       | 22 (156 px)                     | 0     |
| A user message                                | 19 (156 px)                     | 0     |
| A tool line                                   | 22 (156 px)                     | 0     |
| A growing reply                               | 27 (156 px)                     | 0     |
| A mixed burst, one item each 90 ms            | 64 (156 px)                     | 0     |
| A mixed burst, one item each 200 ms           | 94 (156 px)                     | 0     |
| Mixed items in a window at `MAX_WINDOW_ITEMS` | 20 (156 px)                     | 0     |

A dock that grows and shrinks by 48 px moves the rows by 48 px before and after the fix: the end follows the dock. Code and tables were not measured there.

Two more causes were found in review of that fix and measured in a headless WebKit, on the page of `check-main-area.mjs` (pli_108b245e). `followOnAppend` follows only when the last row is a new one and the count grew:

3. **A row that joins before the last, or a last row that is replaced, was not followed.** A room orders every agent's items by when they were made (`roomView`), so another agent's reply can land before the newest row. The end was then left 44 px below the view, and 58 px when a waiting notice replaced the last tool lines.
4. **The last page was followed by a reader who was not at the live end.** A reader at the end of the pages loaded, with later ones still to come, was thrown 540 px when the last page landed.

The list now goes to the end itself, in the commit that changes its rows, when the view stood at the live end before that commit. Each of the three cases then ends within 1 px.

The first version of that (`d778de4d0`) added a cause of its own, found in review and measured in the same headless WebKit:

5. **A reader could not scroll up while a reply grew each frame.** A scroll moves the element before its event is heard. The list judged by the last event, so each growth took the reader back: 15 wheel steps up left the view 0 to 3 px above the end.

The list now reads where the element stands just before the change, against the length it was last laid out at. It asks for no scroll when a commit leaves that length as it was, as a reply's new words do until they are measured. 15 steps of 3 px and of 12 px then leave the end, by at least what was wheeled.

Three more were found by the scroll scenes in a real window and in review, and measured on the same page:

6. **A message sent from far up a full window could stay out of view.** The jump to the end told the window that the reader stood there only at the scroll's event, a frame later. A window full of what the reader had read back took no message that came between.
7. **A window made shorter while a reply grew lost the end.** A row can grow between the new height and the observer's word of it, and the view was then judged against an end it had not gone to yet.
8. **"Jump to latest" showed at the end while a conversation opened, for about 0.2 s.** The rows at the end measured 45 px longer than their estimates. A scroll heard before the view followed was read as the reader leaving, by a second judgment of the end that knew nothing of the growth.

One judgment now answers all of them (`useEndInView`): a view that stood at the end still stands there until it scrolls away from it, whatever grew under it.

One more was found by the opening scene in a real window, and measured on the same page:

9. **A long conversation opened away from its end and jumped to it.** The list showed in the commit that first had rows, before the rows at the end were measured. The newest row was 71 to 103 px from its place for 2 to 9 frames in all 12 openings measured. The list also asked for an earlier page at each opening, because the scroll offset still read as the top.

The list first stayed hidden until the virtualizer reported that its trip to the end had settled (`61c6d285e`), and asked for pages only after that. That added a cause of its own, found in review and measured on the same page (pli_4b6e6082):

- **A conversation opened while its reply grew stayed hidden until the reply stopped.** The virtualizer calls a trip settled after two frames in which nothing moved, and a reply that grows each frame leaves none. The list was still hidden after 1,000 ms.

The list now shows in the first commit where every row from the view's top to the last is measured and the view stands at the end (`showsItsEnd`). In review's reproduction, with a reply growing or tool lines arriving, it then showed in the first frame of every opening, at its end.

Showing that early brought cause 2 back in another place: the opening list itself rose 4 px inside the view that scrolls, which made the content 4 px longer, and the view followed its end there and back. The view now fades and rises as one, and nothing inside it does.

One more was found by the fast reading scene with late pages, in a real window:

10. **A hard scroll that never paused passed the top of the list and was pulled back.** Every line of a reply was estimated as a line of prose, 29 px, and the room above a row was left out. A code block was estimated up to 195 px too tall. While the wheel went on, the virtualizer held those corrections, 854 px in the measured run. The view passed the true top, came back 38 px, and moved 16 px more as the late page landed.

A row is now estimated from the kinds of block in its text: prose, list, code, and table each have their own line height and room. That alone was not enough: the next real-window run (`dda0d9ccd`) still moved up to 41 px against the wheel. Two causes were left:

- **The app draws whole-pixel lines.** The WebKit of macOS, which the app runs in, rounds a line's height down to a whole pixel. The WebKit that Playwright ships draws the fraction. The estimates had been fitted to Playwright's, so each line counted up to 0.7 px too tall in the app.
- **A code block was drawn in two faces.** The browser gives `code` its own monospace face inside the block's face, which made each line 1 px taller than its token. The block now has one face, its token's.

The same 800 rows laid out in a macOS web view at 1200 px then matched their estimates exactly, except 16 rows where the guess of a line's wrap was one line (24 px) off, about as often over as under. With the estimates before, whole-pixel lines came out this much shorter than estimated, on average: code 13.4 px, table 5.7 px, list 5.5 px, and prose 2.5 px a row.

That made the held amount smaller, not zero. In one of two later real-window runs (`f5ae876f9`), a fast read with late pages was still pulled back 10 px at the very top. Two misses explain that amount; the second is inferred from the arithmetic, not observed:

- **The first row of a page counted the wrong room.** The list keeps the items before its first whole turn as context, and drew that row 28 px under them. The estimate did not see them and counted 14 px. It now reads the same items the row is drawn from.
- **A line's wrap was guessed from a count of characters,** at the list's full width. One wrong guess is 24 px. The words are now measured on a canvas in the face that draws them, and wrapped where WebKit breaks a line, in the width the list has (`wrapped-lines.ts`, `text-width.ts`). A new width estimates every unmeasured row again.

Estimates against drawn rows, in Playwright's WebKit with line heights rounded down as the app's are:

| Texts                                   | Rows | Missed at 1200 px | At 700 px | At 560 px |
| --------------------------------------- | ---- | ----------------- | --------- | --------- |
| Replies of a real conversation          | 389  | 0                 | 0         | 0         |
| An agent's reports in Korean            | 300  | 0                 | 0         | 0         |
| Sections of this repository's documents | 81   | 0                 | 1         | 1         |

Each miss is one line, in a section with a 71-character hash that breaks inside. Estimating the 389 replies took 9 to 11 ms. A macOS web view gave the same counts at all three widths.

The texts above are replies. The owner's messages had a miss of their own until 2026-12-23: the bubble's widest, 80% of the list, is the width of its words, with the side room outside it (576 px of words in a 720 px list), and the estimate took that room off (548 px). A message whose last word fell between the two was counted one line, 23 px, too tall. `estimate-checks.mjs` now draws messages that grow by one short word across that edge.

An estimate is kept by the item it was made for, so an item that did not change has to stay the same object. In a room it did not: `roomView` gave each member's item its room ID in a new object for every streamed word, and every member's reply was wrapped again. The timeline now keeps the named items (`MemberItems`). One streamed word, median of 60 in Playwright's WebKit, with 100 long replies in each session:

| Members | Before | After |
| ------- | ------ | ----- |
| 3       | 23 ms  | 0 ms  |
| 5       | 38 ms  | 1 ms  |
| 9       | 66 ms  | 1 ms  |

That browser's clock counts whole milliseconds, so 0 means under one. The installed app was not measured.

## The mechanism

- **Order.** Index 0 is the oldest row of the window. The mounted rows lie in one flow, moved to where the first of them starts, inside a box as tall as every row.
- **An opening list** is hidden until every row in view is measured and the view stands at the end (`showsItsEnd`, `useEndInView`), whether or not a reply is growing. The view that holds it then fades in, unless it continues a view already shown, and the edges start to ask for pages.
- **Above the reader**, a row that is measured or an earlier page that lands is kept from moving the row being read by the virtualizer (`anchorTo: "end"`).
- **At the live end**, within 4 px of it (`END_PX`), the virtualizer follows a row that grows. The list goes to the end itself in the commit that changes its rows, wherever a row joins, or the room the dock covers, which is its end padding (`useDockRoom`, `useEndInView`). It is judged by where the element stood just before that commit, not by the last scroll event. "Jump to latest" shows by the same judgment, so rows that grow never bring it.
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
3. A row taller or shorter than its estimate still leaves a small correction when it is first measured above the reader. What is left is a line that wraps elsewhere than counted, 24 px for one line; it was seen only where a word longer than a line breaks inside.
4. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
5. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end.

## Checks

`check-main-area.mjs` brings tool lines, replies, messages, and a growing reply to the live end, one by one and in a burst, and fails when a row already there comes down more than 1 px between two painted frames. The code before `1d97306ec` fails it. It also types into the message box, and fails when the room between the newest row and the box changes by 1 px in any frame. It brings another agent's reply in before the newest row, at the end and below a reader, lands the last page under a reader at a loaded end, and takes one page through seven endings that replace the last items. It wheels up from the end while a reply grows each frame, and fails when the view is then less far above the end than was wheeled; the list of `d778de4d0` fails it. The list of `870606fc8` fails the join at the end, the last page, and the endings. It makes the window shorter while a reply grows, and sends a message from several pages up a full window.

It opens a conversation in the app's own pane too, with a first window that lands before the wait is named and after. It fails when "Opening the conversation" stays over the messages, when "Jump to latest" shows in any frame, when the newest row is more than 1 px from its place in a frame that shows the list, or when an earlier page is asked for (`opening-checks.mjs`). The list of `b1dd4e556` fails it.

No other automated check judges the reader's scroll. The owner judges the list on the installed preview (rule_6521fb1a). `live-end.test.ts` checks the live-end judgment, and `row-estimate.test.ts` checks the estimates. `estimate-checks.mjs`, which `check-main-area.mjs` runs, draws one row of each shape in a wide and a narrow window and fails when one is more than 1 px from its estimate. It also reads an earlier page up to its top and fails when the list's length changes by more than 1 px. `wrapped-lines.test.ts` checks where a line breaks. The harness rounds each line's height down as the app's WebKit does (`app-lines.ts`), so every check in it judges the rows a reader sees.
