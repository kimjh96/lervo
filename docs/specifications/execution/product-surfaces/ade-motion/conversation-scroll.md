# ADE conversation scroll

Status: `active`
As of: 2026-12-23

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list is built, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_ef44d94c, pli_50a93aec).

## Decision

The conversation list is a virtual list in reading order from the top, and the virtualizer's own chat settings keep the reader's place: `anchorTo: "end"`, `followOnAppend`, and `scrollEndThreshold`. The interface adds no correction of its own. Besides the virtualizer, the scroll is written for a reader's action and when the view's height or the dock's room changes at the live end (`useEndInView`).

The list before this one, merged as #2001, was laid out from its end (`column-reverse`) and turned the virtualizer's place keeping off. The owner rejected its preview (`a9369d69c`) on 2026-12-22: it still jumped, while the reference chat list they had given (`RoomMessageList.tsx`) did not when they tried it. That list had been described as the same as the reference without a comparison of the settings. The reference leaves the virtualizer's place keeping on. "Do not correct" ruled out the interface's own added code, not the library's default behavior (pli_50a93aec).

The owner accepted the preview of this list (`f21b27c01`) on 2026-12-22. It merged in #2013 as `25b5a930b` and first shipped in ADE 0.27.12 (`2b7767fa0`), installed the same day. The owner rejected the installed app the same day: each time a message arrived, the view twitched upward ("스크롤 또 왜 망가졌냐. 메시지 새로 올라올때마다 위로 움찔거리잖아", pli_fccd7b72). The scroll code is the same in the accepted preview and in 0.27.12. The preview had been judged by reading up, and nothing had measured what arrives at the live end. [What arrives at the live end](#what-arrives-at-the-live-end) names the cause. The owner accepted the preview of the fix (`1d97306ec`, pli_24a68018).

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

A dock that grows and shrinks by 48 px moves the rows by 48 px before and after the fix: the end follows the dock. Messages of other agents, code, and tables were not measured.

Known limits of this list, left to #2046 (pli_7a1de43e):

- The virtualizer follows only a new last row that was appended. Another agent's reply that joins before the newest row leaves the end 44 px below the view, as in 0.27.12. A last row replaced by another without the count growing leaves it 58 px below, where 0.27.12 stayed at the end.
- When the last page lands under a reader at a loaded end, the row they read moves 540 px, as in 0.27.12.

## What the whole list as a layer costs

On 2026-12-23 the owner's Mac (24 GB) froze. macOS had just recorded that the web process of ADE 0.27.12 held 11.4 GB, 55 minutes after it started; after the restart it passed 7 GB within minutes. Almost all of it was graphics memory (pli_6e4f7888).

**The cause.** WebKit on macOS 26.5.1 gives an element a layer of its own while an animation needs one. When that element is the whole conversation, tens of thousands of pixels tall, WebKit kept the layer's tiles after it dropped the layer, so each pass added memory that never came back. Two things in 0.27.12 did this:

1. The rows' box was placed with `transform: translateY` (`Conversation.tsx`, since #2013). Each row that faded in made that box, as tall as the mounted rows, a layer and dropped it again.
2. The list itself ran the arrival of a conversation that opens (`.list[data-placed="arrive"]` in `Conversation.module.css`), once for each conversation opened.

**The rule.** Nothing between the scroller and a row takes a transform, an opacity, a filter, `will-change`, or an animation. The rows are placed by layout, and the scroller, which is only as tall as the view, runs the arrival. A single row may fade: rows up to 6,000 px tall kept nothing.

Measured in a `WKWebView` over a page with the app's structure, one run of each, as the process's footprint:

| What the page did                                | First to last (MB) |
| ------------------------------------------------ | ------------------ |
| Rows fade in; their box placed by a transform    | 588 to 3,379       |
| The same; their box placed by layout             | 211 to 244         |
| The whole list fades, by opacity alone           | 574 to 1,930       |
| The scroller fades and rises in the list's place | 332 to 342         |

## What each row as a layer saves

With the growth gone, a conversation that messages kept arriving in still held several hundred MB, and gave most of it back within seconds of the last message (pli_2e6bc861). The rows were drawn into the scroller, which is as wide as the window, so WebKit held tiles for the empty margins too: a scroller 760 points wide held 263 to 394 MB where the full width held 482 to 623. The rest is likely tiles drawn again for each row that arrives while WebKit still holds their earlier copies; that reading comes from tile counts, not from WebKit itself.

**The rule.** Each mounted row is a layer of its own for as long as it is mounted (`will-change: transform` on `.row`). It is one row, not the list, so the rule above still holds.

Measured in a 1920 by 985 point `WKWebView` at 2x over the app's conversation, as the process's footprint in MB. Three runs of each, alternated; each range covers the readings from 4 to 20 seconds in. The still conversation before the change is one run.

| What the page did            | Rows in the scroller | Each row a layer |
| ---------------------------- | -------------------- | ---------------- |
| A message each 400 ms        | 446 to 622           | 208 to 336       |
| The conversation open, still | 209                  | 113 to 125       |

Those runs set the rule by an added style. One run of the interface built with it held 277 to 377 MB with messages and 117 to 120 MB still. The process held 51 to 53 MB before the conversation in most runs and 110 to 112 MB in others, for a reason not known, and runs that started higher read higher.

In one run of each with rows as layers, 150 seconds of messages stayed between 209 and 408 MB with no rise over the run, and a minute of scrolling through 3,000 messages ended at 335 MB. What held the rest is under [What an arriving message draws](#what-an-arriving-message-draws). Not known: the figures in the installed app over hours.

## What a change of conversation draws

Rows as layers did not lower the memory of changing conversations: Nari measured 339 to 531 MB before them and 339 to 523 after (pli_a7e72a35). With the change held still halfway, WebKit held four pictures as large as the view, about 25 MB each at 1687 by 936 points and 2x. Two styles made them, each once in the view that leaves and once in the one that comes (pli_9aee6583):

1. **The pane was positioned** (`position: relative` on `.pane`), only so that the wait and a failure could hang from it.
2. **The scroller faded at its bottom edge** (`mask-image` on `.scroller`), also at the live end, where the last row stands above the dock and nothing lies at that edge.

Held still, the process held 234 to 243 MB as it was, 162 without the mask, and 106 to 108 without both, with no picture as large as the view left.

**The rule.** The pane is not positioned: the wait, a failure, and the conversation share one grid cell. The scroller takes its fade only above the live end. Screenshots in Playwright's WebKit of the live end, of four places above it, and of the wait and a failure over the conversation, in light and dark, were the same before and after, or differed by at most 2 of 255 at the edges of letters.

Measured in the same `WKWebView` over 110 seconds of changing between two conversations of 3,000 messages, as the process's footprint in MB. Before and after ran side by side, and each range leaves out the first reading.

| A change each | Start (before, after) | Before                                     | After                                      |
| ------------- | --------------------- | ------------------------------------------ | ------------------------------------------ |
| 4 seconds     | 144, 144              | 203 to 317 at a change, 166 to 190 between | 154 to 222 at a change, 141 to 166 between |
| 1.2 seconds   | 83, 85                | 325 to 394                                 | 196 to 285                                 |

What is left at a change each 1.2 seconds is mostly the new view being drawn: with every motion and the leaving copy off as well, 24 seconds of it held 205 to 267 MB. WebKit gives it back late: about 4 seconds after the last change the process held 161 to 162 MB. Not known: the figures in the installed app.

## What an arriving message draws

Three things WebKit drew for each arrival were as large as the window, though nothing that large had changed (pli_2e6bc861). WebKit gives such pictures back late, so several copies were held at once. At 1920 by 985 points and 2x:

- **The window's own tiles, 32 MB.** The list was a box as tall as all its rows, and each new height for that box had all eight tiles drawn again. Changed one at a time in a still conversation, the scroll position, the rows' place, and an added row drew the tiles once at most; 18 changes of the height drew them 18 times. Moving a mark at the list's end by the same amounts drew them twice and scrolls exactly as far, so the length is now that mark's place (`.end`).
- **Tiles around the window, 58 MB.** WebKit keeps a margin of 512 points drawn around a page that can scroll. In a still conversation, with every tile drawn, the process held 153 MB with the margin and 94 without. The window never scrolls whole, so `global.css` says so (`html { overflow: hidden }`).
- **The bottom fade, 24 MB, and the tiles again.** A message or a reply lengthens the list a frame before the view follows. A scroll heard in that frame counts the view as away from its end, so the fade and "Jump to latest" come for about 15 ms, and each time the tiles are drawn again. A tool line does not do this, and 12 of them drew the tiles once. Judging the live end by the list as it was before the arrival removes it; that is the work of pli_9713a311, not of this change.

Process footprint in MB while messages arrive, side by side, one run of each, without the first two readings, which hold the opening:

| Conversation and pace                                                      | Before                  | After                  |
| -------------------------------------------------------------------------- | ----------------------- | ---------------------- |
| 600 items, the most the app holds; a message each 2 seconds for 30 seconds | 185 to 243, highest 332 | 93 to 176, highest 241 |
| 3,000 items at first; a message each 0.4 seconds for 40 seconds            | 244 to 390              | 168 to 306             |

What is left above 200 MB is the fade and what it draws again. With pli_9713a311's change merged in as well, the first case held 118 to 154 MB in most readings, and 187 at its highest.

These are figures of the interface harness in the system's web view. Not known: the figures in the installed app.

## The mechanism

- **Order.** Index 0 is the oldest row of the window. The mounted rows lie in one flow, placed by layout (`inset-block-start`) where the first of them starts. A mark placed where the last row ends (`.end`) makes the log scroll as far as every row; no box is that tall ([What an arriving message draws](#what-an-arriving-message-draws)). The rows are never placed by a transform ([What the whole list as a layer costs](#what-the-whole-list-as-a-layer-costs)).
- **The first row.** A row takes its marks and its speaker line from the items before it. A window with earlier history therefore starts its list just after its first item that shows and has a speaker, and keeps what comes before as context (`firstSettledRow`). What arrives after that item does not move the start, and a page that lands before the window does not change the rows shown, with one exception each. An agent message that a later copy repeats word for word gives its place to the copy (`repeatedMessages`). When it is the item the list starts after, the start moves to just after the next item that shows and has a speaker. A notice folds when the page before it brings an earlier notice about the same stop or the same unsure message (`noticesOver`), and the row after it then takes the marks of what it follows now. Until ADE 0.27.20 the list started at the owner's first message after the first item. A message sent into a window that held agents' work alone became that start, and every row before it left the list (pli_bca061c1). They came back once the window held an older message of the owner's or the whole history. Where agents had written more than a window holds (`MAX_WINDOW_ITEMS`), neither happened: the window is trimmed to its newest items at the live end, the one row left makes no scroll, and nothing asked for another page. Opening the conversation again reads only the newest page, so the rows came back once agents had written a page since the message, and could stay hidden before that. In the interface harness the row before the message was out of view in every frame followed, 61 of 61, in 5 of 5 runs in light and 5 of 5 in dark. The app recorded the message moving 657 to 665 px as a page landed 3 times on 2026-12-24.
- **Above the reader**, a row that is measured or an earlier page that lands is kept from moving the row being read by the virtualizer (`anchorTo: "end"`).
- **At the live end**, within 4 px of it (`END_PX`), the virtualizer follows a row that grows and a row that arrives. The room the dock covers is the list's end padding (`useDockRoom`), which the virtualizer does not follow, so the list goes to the end itself in the commit that changes it (`useEndInView`).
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

## The record of a move

A jump that shows only now and then cannot be found from test scenes alone, so the app records each move of the view that no reader made, on this computer, when it happens (pli_78793133). It records and corrects nothing.

- **What counts.** In each painted frame that changed, a row that both frames show should have moved by the reader's own scroll and by nothing else. The rest is the jump: the row's move on screen, plus the scroll place's change, less the part the virtualizer wrote. A jump of 2 px or more is recorded. At the live end the view follows what arrives, so there a frame that carries the rows up by 32 px or less, one line of text, is following and no jump. A move is over once painted frames showed the view standing still for more than 150 ms, and the frames seen before its last one cover at most a second. The time a late frame took ends no move, because no frame showed the view standing: counted, it recorded a twitch of one frame as two moves on a loaded Mac (pli_5a310b41). So when frames stop within about 150 ms of a move, as in a hidden window, the first jump after the stop joins that move, whether or not one caused the other: no frame tells them apart (pli_35c08839). `gapMs` is the longest wait before any frame that jumped, the move's first one included, so the line does not say where that wait was. What `spanMs` has over a second is never more than the wait before the move's last frame: a frame or so over is an ordinary move without end, and a span far over holds a stop, so its `moved` may add two moves. A `gapMs` longer than `spanMs` came before the move began and joined nothing. In a line of about a second or less, a long `gapMs` that fits inside `spanMs` may be either, and the line cannot tell.
- **Reading.** `useViewMoves` (`apps/ade/src/features/conversation/view/view-moves.ts`) reads where the mounted rows stand after a frame painted, and only while the view scrolls, receives rows, or changes size, and for 200 ms after. A scroll or a new size is read in the frame that shows it, so rows that twitch for a single frame are recorded. A timer asked for inside the frame brings the reading after its paint. A `MessageChannel` message for every frame did the same and raised the page's peak memory in WebKit from 148 MB to 185 MB, where the timer reaches 145 MB (medians of eight openings each on a test page, pli_933f07a9). It writes nothing to the page. `ViewMoves` (`apps/ade/src/features/conversation/model/view-moves.ts`) judges the frames.
- **Where it is kept.** The shell appends JSON lines to `view-moves.log` in the [host state directory](../ade-session-host-protocol.md#host-state-directory) (`apps/ade/src-tauri/src/view_moves.rs`). The interface gathers moves for one second and sends at most 64 in one call. Several apps can share one state directory, so a shell holds `view-moves.lock` while it writes and counts the file's size anew each time. It waits at most half a second for another shell that holds it (`LOCK_WAIT`). Then the write fails, as under "Failure".

| Event                | Fields                                                | Meaning                                                                                                    |
| -------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| every event          | `appVersion`                                          | The version of the app that wrote the line.                                                                |
| `view.moved`         | `atMs`, `spanMs`, `frames`                            | The time of day the move began, how long it took, and how many frames moved.                               |
|                      | `moved`, `largest`, `read`                            | The jump in all, in its largest frame (down is positive), and how far the reader scrolled meanwhile.       |
|                      | `gapMs`, `unreadFrames`                               | The longest gap between two frames, and the frames since the last move that shared no row and say nothing. |
|                      | `live`, `fromEndBefore`, `fromEndAfter`               | Whether the view stood at the live end, and its distance from the end before and after.                    |
|                      | `rowsBefore`, `rowsAfter`, `listChange`, `viewChange` | What came up to 250 ms before the move or during it: earlier rows, new rows, and changes of height.        |
|                      | `input`, `inputAgoMs`, `openForMs`                    | The kind of the reader's last input and its age, and how long the conversation had been open.              |
| `view.moves_dropped` | `count`                                               | Moves that were not kept, because the queue was full or a write failed.                                    |

**Privacy.** Every field is a number, a flag, or one of `none`, `wheel`, `key`, and `pointer`. The shell refuses any other field or name, so no conversation text, key, or identifier can reach the file. Nothing sends the file anywhere.

**Failure.** A move the shell could not write is counted and reported by the next call that succeeds. A kill during a write can leave part of a line; the next write starts a line of its own after it (`apps/ade/bounded-log/src/lib.rs`), so only the cut line cannot be read. A log with no lines means that no move was recorded, not that the view never moved; the limits below say what it misses.

**Limits.**

1. A change inside a row whose top stays in place is not seen, and neither is a row in mid-view that grows and pushes only the rows under it.
2. A frame that shares no row with the one before it cannot be judged. `unreadFrames` counts those frames.
3. The scroll thread's own movement that a scroll write discards is not seen on its own.
4. A smooth scroll the interface starts, or one that focus causes, counts as the reader's.
5. While the view rests, a scroll that a script writes late in one frame and takes back in the next is not seen: the browser tells of a scroll only in the frame after it.
6. At the live end every arrival taller than 32 px is recorded, since a reader sees it as a step. A busy conversation can therefore fill the log, about 1,700 moves, within hours.

## Checks

`check-main-area.mjs` brings tool lines, replies, messages, and a growing reply to the live end, one by one and in a burst, and fails when a row already there comes down more than 1 px between two painted frames. The code before `1d97306ec` fails it.

`list-layer-checks.mjs`, which it runs, opens a conversation that arrives and fails when anything between the scroller and a row could make the list a layer, or when the scroller does not run the arrival. It also fails when the pane is positioned, when the scroller is masked at its live end or a row reaches into the fade's room there, or when nothing fades above it. It checks the causes and measures no memory. The `busy-conversation` scenario of `measure-webview.mjs` measures the memory in the release shell ([performance](../../../../foundation/ade-convention/performance.md)).

`view-move-checks.mjs`, which it also runs, moves the rows of a resting conversation for one painted frame, at the live end and further up, and fails when that leaves no record or when rest leaves one.

`view-moves.test.ts` checks which frames count as a jump and what the page sends; the shell's own tests check what reaches the file. No automated check judges the reader's scroll. The owner judges the list on the installed preview (rule_6521fb1a). `live-end.test.ts` checks the distance from the end and the live-end judgment, and `row-estimate.test.ts` checks the estimates.
