# ADE conversation scroll

Status: `active`
As of: 2026-12-23

Part of [ADE motion](../ade-motion.md), "Following the stream". It records how the conversation list is built, what was measured in the installed app's WebKit, and what the choice leaves moving (pli_ef44d94c, pli_50a93aec).

## Decision

The conversation list is a virtual list in reading order from the top, and the virtualizer's own chat setting keeps the reader's place: `anchorTo: "end"`. The interface adds no correction of its own. It tells the virtualizer one thing about it: from where a row's first height moves the reader's place (`first-height.ts`). Besides the virtualizer, the scroll is written for a reader's action, and to go to the end when the rows, their measured length, the view's height, or the dock's room change while the view stands at the live end (`useEndInView`). The list no longer uses the virtualizer's `followOnAppend`, which knows only a new last row (pli_108b245e), nor its following of growth at the end, which `scrollEndThreshold` turns off (`NEVER_AT_END`): it took a reader's first pixel up for the rounding of its own last write, and took them back.

The list before this one, merged as #2001, was laid out from its end (`column-reverse`) and turned the virtualizer's place keeping off. The owner rejected its preview (`a9369d69c`) on 2026-12-22: it still jumped, while the reference chat list they had given (`RoomMessageList.tsx`) did not when they tried it. That list had been described as the same as the reference without a comparison of the settings. The reference leaves the virtualizer's place keeping on. "Do not correct" ruled out the interface's own added code, not the library's default behavior (pli_50a93aec).

The owner accepted the preview of this list (`f21b27c01`) on 2026-12-22. It merged in #2013 as `25b5a930b` and first shipped in ADE 0.27.12 (`2b7767fa0`), installed the same day. The owner rejected the installed app the same day: each time a message arrived, the view twitched upward ("스크롤 또 왜 망가졌냐. 메시지 새로 올라올때마다 위로 움찔거리잖아", pli_fccd7b72). The scroll code is the same in the accepted preview and in 0.27.12. The preview had been judged by reading up, and nothing had measured what arrives at the live end. [What arrives at the live end](#what-arrives-at-the-live-end) names the cause. The owner accepted the preview of the fix (`1d97306ec`) on 2026-12-22 (pli_24a68018). That list ships alone, in #2103 (pli_cf992b10). The code changed after it, for causes 3 to 12 there, so the acceptance does not cover the code as it stands. The owner judges one preview of all of it, after its reviews and CI end (pli_c879f4da).

The list runs on `@tanstack/react-virtual` 3.15.4 (virtual-core 3.22.2), whose `anchorTo` the earlier 3.13.12 did not have. The interface carries no patch of it.

## What the installed WebKit does

Measured in a hidden `WKWebView` on macOS 26.5.1, driven by trackpad wheel events, over the last 2,000 items of a real conversation. A picture of each painted frame was compared with where the wheel put it. The test page mounts the app's `Conversation`; it is not the installed app.

1. **A scroller laid out from its end paints a frame displaced by any change of its height during a scroll.** A virtual list's height changes each time a row is first measured, so reading up jumped again and again. The top-down list does not have this cause.
2. **A large correction can blank the view.** After a wheel event the virtualizer holds its corrections until 150 ms pass without another, then writes them at once. When a new swipe starts on that write, WebKit continues for 1 to 3 frames from the old place, where no row is mounted. Tool lines are 25 to 28 px tall and were estimated at 72 px, so the held amount reached about 3,300 px. Rows are now estimated by kind and text (`estimatedRowHeight`), which leaves little to correct. The cause was found later, and is gone: [A place told from before the write](#a-place-told-from-before-the-write).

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

A row now holds only the room above it, which is known when it mounts, so no row changes height because another arrives. The dock's room is the list's own end padding.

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

6. **A message sent from far up a full window could stay out of view.** The jump to the end told the window that the reader stood there only at the scroll's event, a frame later. A window full of what the reader had read back took no message that came between. One gap was left after that: the jump asked whether the window reached the end as it began, and went there in a later commit. A message that came between left the window saying more exists later, with nothing to read it: in the main area harness the message stayed out of view, about 7,100 px down, in 10 of 10 runs that brought it there. The commit that makes the jump now asks for the newest page itself, by the window it shows (`useJump`).
7. **A window made shorter while a reply grew lost the end.** A row can grow between the new height and the observer's word of it, and the view was then judged against an end it had not gone to yet.
8. **"Jump to latest" showed at the end while a conversation opened, for about 0.2 s.** The rows at the end measured 45 px longer than their estimates. A scroll heard before the view followed was read as the reader leaving, by a second judgment of the end that knew nothing of the growth.

One judgment now answers all of them (`useEndInView`): a view that stood at the end still stands there until it scrolls away from it, whatever grew under it.

One more was found by the opening scene in a real window, and measured on the same page:

9. **A long conversation opened away from its end and jumped to it.** The list showed in the commit that first had rows, before the rows at the end were measured. The newest row was 71 to 103 px from its place for 2 to 9 frames in all 12 openings measured. The list also asked for an earlier page at each opening, because the scroll offset still read as the top.

The list first stayed hidden until the virtualizer reported that its trip to the end had settled (`61c6d285e`), and asked for pages only after that. That added a cause of its own, found in review and measured on the same page (pli_4b6e6082):

- **A conversation opened while its reply grew stayed hidden until the reply stopped.** The virtualizer calls a trip settled after two frames in which nothing moved, and a reply that grows each frame leaves none. The list was still hidden after 1,000 ms.

The list now shows in the first commit where every row from the view's top to the last is measured and the view stands at the end (`showsItsEnd`). In review's reproduction, with a reply growing or tool lines arriving, it then showed in the first frame of every opening, at its end.

Rows above the view are measured after that, a few in a frame, and each height moves the view by the difference. WebKit scrolls to whole pixels, so a move by part of a pixel leaves the view up to 1 px short of its end. The list is meant to go to its end again in the commit that made it longer. It compared that commit with the length the rows measured since then made, not with the length it was last laid out at, so it took the list for unchanged and stayed short for 1 or 2 frames. Row heights with a fraction showed it: with 0.45 to 0.8 px added to each row, 7 of 12 openings on a Mac, and all 4 opening scenes in Linux CI at `ef9b068aa` without anything added. The list now keeps the length each commit laid it out at (`laidOut` in `useEndInView`).

Showing that early brought cause 2 back in another place: the opening list itself rose 4 px inside the view that scrolls, which made the content 4 px longer, and the view followed its end there and back. The view now fades and rises as one, and nothing inside it does.

One more was found in review and measured on the same page (pli_d0c17226):

10. **A reply that grew a line at a time, slowly, lost the live end.** A scroll rests on whole pixels, and a line is 24.6 px. The virtualizer followed each line by the line's own height, so the view fell behind by the fraction. Lines less than 150 ms apart hid it. With a line each 200 ms the view fell more than 4 px behind, after 7 lines at the soonest, and followed no more: 24 lines left it up to 522 px above the end. ADE 0.27.12 and the list of `1d97306ec` do the same.

The list now goes to the end in the commit that shows the measured growth too. In 12 combinations of length, width, and wait, 24 such lines each left the view 0 px above the end.

The last was found in review and measured on the same page (pli_ea76bd83):

11. **A tool line under a reply came down for one frame while the reply grew.** The virtualizer renders in the frame of a measurement only when it scrolls for it. Between a scroll to the end and that scroll's event it leaves the view to the scroll already asked for, and renders a frame later. A reply that grew by more than the dock's room in that time was painted in a list still as long as before, so the tool line came down by up to 66 px and went back in the next frame. It showed in 2 of 10 runs in review.

The list now renders in the frame that measures the growth while the view stands at the live end (`useGrowthInFrame`). It writes no scroll for it. A reply that grew by 32 sentences at once, three times, over a tool line, brought the line down 65 to 67 px in 20 of 20 runs before and in 0 of 20 after: 5 runs each at 820 and 1200 px wide, in light and dark. In review's scenes, where several replies grow while other items arrive, rows came down in 16 of 40 runs before (127 px at most) and in 0 of 40 after.

One more came with the row that opens its space as it arrives, and was found in review in a real window at `032b46998` (pli_c87f5c51):

12. **A reply that grew while its row opened stepped by all of that growth at once.** The opening read the height to open to once, as the row mounted, and clipped the row until it ended. What the reply grew by in those 200 ms was hidden until the opening ended, and then showed in one frame: 132 px in 4 of 4 runs. On the page of `check-main-area.mjs`, with the opening held halfway while the reply grew by 8 sentences, the row stood 94 px tall at the end of the opening and 611 px in the next frame.

An opening now adds what its content grew by to the whole move, both to where it comes from and to where it goes (`onContentResize` in `packages/ui/src/motion/content-growth.ts`). Growth shows in the frame after it is measured, as it does in a row that is already open, and the opening keeps its clock. What joins the row while it opens is watched from then on, too. When another agent's item lands just before a reply that is opening, the reply's row gains a line that names its speaker; only what the row held as the opening began was watched at first, so that line showed all at once at the end (pli_f0b04699).

## What the whole list as a layer costs

On 2026-12-23 the owner's Mac (24 GB) froze. macOS had just recorded that the web process of ADE 0.27.12 held 11.4 GB, 55 minutes after it started; after the restart it passed 7 GB within minutes. Almost all of it was graphics memory (pli_6e4f7888).

**The cause.** WebKit on macOS 26.5.1 gives an element a layer of its own while an animation needs one. When that element is the whole conversation, tens of thousands of pixels tall, WebKit kept the layer's tiles after it dropped the layer, so each pass added memory that never came back. Two things in 0.27.12 did this:

1. The rows' box was placed with `transform: translateY` (`Conversation.tsx`, since #2013). Each row that faded in made that box, as tall as the mounted rows, a layer and dropped it again.
2. The list itself ran the arrival of a conversation that opens (`.list[data-placed="arrive"]` in `Conversation.module.css`), once for each conversation opened.

**The rule.** Nothing between the scroller and a row takes a transform, an opacity, a filter, `will-change`, or an animation. The rows are placed by layout, and the scroller, which is only as tall as the view, runs the arrival. A single row may fade: rows up to 6,000 px tall kept nothing.

The scroller's edge mask (`mask-image`) had a part in it. In a second measurement of the first cause, in a system `WKWebView`, one run each, the footprint ended at 1,169 MB with the mask and at 120 MB without it. The mask is older than the growth, so the transform was removed and the mask stays.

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
- **The bottom fade, 24 MB, and the tiles again.** A message or a reply lengthens the list a frame before the view follows. A scroll heard in that frame counts the view as away from its end, so the fade and "Jump to latest" come for about 15 ms, and each time the tiles are drawn again. A tool line does not do this, and 12 of them drew the tiles once. The live end is judged by the list as it was before the arrival (pli_9713a311), which removes it.

Process footprint in MB while messages arrive, side by side, one run of each, without the first two readings, which hold the opening:

| Conversation and pace                                                      | Before                  | After                  |
| -------------------------------------------------------------------------- | ----------------------- | ---------------------- |
| 600 items, the most the app holds; a message each 2 seconds for 30 seconds | 185 to 243, highest 332 | 93 to 176, highest 241 |
| 3,000 items at first; a message each 0.4 seconds for 40 seconds            | 244 to 390              | 168 to 306             |

Both columns were measured before the live end was judged that way, so what is left above 200 MB is the fade and what it draws again. With that change merged in as well, the first case held 118 to 154 MB in most readings, and 187 at its highest.

These are figures of the interface harness in the system's web view. Not known: the figures in the installed app.

## The mechanism

- **Order.** Index 0 is the oldest row of the window. The mounted rows lie in one flow, placed by layout (`inset-block-start`) where the first of them starts. A mark placed where the last row ends (`.end`) makes the log scroll as far as every row; no box is that tall ([What an arriving message draws](#what-an-arriving-message-draws)). Rows mounted above them only to be measured lie aside, hidden and out of that flow (`data-aside`, `firstInFlow`), so they displace nothing in view. No row is placed by a transform ([What the whole list as a layer costs](#what-the-whole-list-as-a-layer-costs)).
- **The first row.** A row takes its room and its speaker line from the items before it. A window with earlier history therefore starts its list just after its first item that shows and has a speaker, and keeps what comes before as context (`firstSettledRow`). What arrives after that item does not move the start. Until ADE 0.27.19 the list started at the owner's first message after the first item. A message sent into a window that held agents' work alone became that start: every row before it left the list for one frame or more, the message stood at the top, and it went 657 to 665 px down when the next page landed. The app recorded that move 3 times on 2026-12-24, each within 0.3 s of a sent message (pli_6fb7a417).
- **An opening list** is hidden until every row in view is measured and the view stands at the end (`showsItsEnd`, `useEndInView`), whether or not a reply is growing. The view that holds it then fades in, unless it continues a view already shown, and the edges start to ask for pages.
- **Above the reader**, a row that is measured or an earlier page that lands is kept from moving the row being read by the virtualizer (`anchorTo: "end"`). A row's first height counts as above the reader when the row starts above the lower edge of the room over the first row (`judgeHeight`); any later height keeps the virtualizer's own rule.
- **At the live end**, within 4 px of it (`END_PX`), the list goes to the end itself in the commit that changes its rows, wherever a row joins, its measured length, or the room the dock covers, which is its end padding (`useDockRoom`, `useEndInView`). It is judged by where the element stood just before that commit, not by the last scroll event. "Jump to latest" shows by the same judgment, so rows that grow never bring it. A reader who scrolls up leaves the end with the first pixel while the scroll runs (`readersScroll`), and their scroll ends the list's own on its way to the end. A place told late, where the list just moved the view from, is no scroll of theirs ([A place told from before the write](#a-place-told-from-before-the-write)). Until then a row that opened its space made the list longer each frame, and a reader still within the 4 px was taken back each time. Where the scroll comes to rest within 4 px, the view stands at the end again, so a hand that moves the wheel by 1 px during a growing reply stops the following only until then. A row that grows there is laid out in the frame that measures it (`useGrowthInFrame`). A row that arrives there opens its space from nothing over `enter` as it fades in (`apps/ade/src/features/conversation/view/ArrivingRow.tsx`), and the list follows it the same way, as a reply that grows. It is measured with the commit that mounts it, once that has begun, so the list never takes its whole height before. Left to the virtualizer, a row that mounts within 150 ms of a scroll was not measured then: the list went as far down as the row's estimate and came back (`measureMounted`, pli_8a5ecaca). The room above it is a box inside the row, not padding, because padding keeps its size at any height. A row that unmounts while it opens is measured again before the reader comes to it.
- **Below the reader**, a row that grows, is measured, or arrives moves nothing in view, because the layout runs from the top.
- **A view that is resized** at the live end stays there: the browser keeps the view's top, so the list goes to the end in the frame of the resize (`useEndInView`).
- **Pages** load when the view comes near an edge of the window: within 8 viewports of the first row once the reader has left the live end, 1.5 at the live end (`EARLIER_VIEWPORTS`), and within 3 of the last row (`LATER_VIEWPORTS`). An earlier page asked for from there is read and measured before the reader meets it ([a page lands under a running wheel](#what-a-reader-meets-at-the-top)). The distance is read from the virtualizer's offset, since the element lags it while a correction is held; read from the element, one page asked for the next. The list also asks as the scroll comes to rest, since a reader who wheels on at the very top scrolls nothing. When the window changes, the list asks again only at the edge that grew (`grownEdges`).
- **An earlier page waits beside the list** while the reader is away from the live end (`usePageLanding`). Its rows are measured four a frame, laid aside, and it lands with the heights they were measured at once the scroll rests. Those heights hold for the width they were measured at, so a view that changes its width measures them again. A reader who comes near the top first, with fewer than 8 rows above the view (`pageStep`, `OVERSCAN_ROWS`), gets every row measured by then at once, the nearest ones, and the rest wait on. The rows at the place before they land and at the one after are both mounted then ([A place told from before the write](#a-place-told-from-before-the-write)), whichever the wheel leaves the view at. No row lands there unmeasured. The room over the first row (`EarlierFailureLine`) stays until the list's first row is the conversation's first. At the live end a page lands at once.
- **The list writes its scroll as a distance** from where the element stands, not as a place (`distanceScroll`, the virtualizer's `scrollToFn`). The app's WebKit scrolls on a thread of its own, and a place written while the wheel runs undoes the part of the wheel the page has not seen. For two frames after a write farther than the view, a place the thread tells from before the write is read with the distance still to come, the sum of them when more than one write is on its way ([A place told from before the write](#a-place-told-from-before-the-write)). Both places are taken inside the element's ends: a window that lets go of half its rows as the view goes to the live end leaves the element well short of the distance written.
- **The ends do not bounce** (`overscroll-behavior: none`): a bounce refused the scroll written as an earlier page landed.
- **The reader's actions**: "Jump to latest" and a message the reader sends wait for the newest page and go to the end in the commit that shows it (`useJump`), and a question the reader asks to see is brought to the middle of the view. The End key and Command with the down arrow make the same jump (`apps/ade/src/features/conversation/view/jump-to-latest.ts`). Left to WebKit, they started a smooth scroll of its own to the end of the rows loaded, which any scroll the list writes meanwhile ends where it is. In Playwright's WebKit, in a room of four agents read back 20 pages, the reader stopped 14,846 to 31,423 px above the end in 8 of 8 runs at `38fd00d14`: a row passed on the way had lost its speaker line since it was measured, and its height was corrected by 50 px (pli_a3a0f8c9). The real app was not measured.
- **One session's items** fill a view. An item id is the item's position in its session (`item_id` in `paging.rs`), so the window, the rows an earlier page shows over, and each row's measured size name items of one session only. The window records the session whose items it holds (`sessionId` in the conversation store). Within one workspace view, a window that comes to hold another session's items, such as a stopped session reopened as a new one, starts a view of its own (`shownSession`). Work just sent and a conversation still opening hold no session's items, and the view they start continues into the session that answers. The new view shows its rows at once, as reopened content does (pli_3245e595, pli_885d6482).
- **A line the reader presses** opens its details under it. Away from the live end, the line keeps its place. At the live end, the list follows the end, so the details come into view above the dock and the line rises by their height.

## What still moves

These are limits, stated so a reader can test them. None has a correction of the interface's own.

1. A line opened or closed at the live end moves by its details' height, 98 px in the measured case. Kept in place, its details would open behind the dock.
2. An earlier page that lands before its rows are measured, at the live end, makes that frame longer, because it lays out the whole page. The figures here are from before pages waited (`usePageLanding`), when every page landed so. A page of 100 items took a median of 27 ms in Playwright's WebKit instead of 20 to 21 ms, and 29 ms at most instead of 27 ms (two rounds of 12 openings each, 16 lines of code in every reply). With bulleted replies the median was 30 to 31 ms and the longest frame 38 ms, over the 33 ms budget. In review, in the same engine, the frame a page of long replies landed in took 70 to 88 ms instead of 26 to 30 ms, one such frame a run (`f06dffcd3`). In review's real-window captures of `244dc6345`, layouts stood 12 to 35 ms apart as 32 pages landed, in 5 runs. That is the time between two layouts, not the cost of one frame, and which of those pages held long replies was not recorded.
3. A view that starts for another session's items starts from the live end, with its message box mounted again: a reader who scrolled up in the rows a stopped session saved, or who typed in the message box, finds the view at the end and the message box without focus. Its draft stays (`draftKey`).
4. A reader who starts to wheel before the rows of a window just opened are measured, about 2.5 s for 600, and wheels to the very top without a pause of 150 ms, is pulled back there once: 239 px in the app's font and 61 to 100 px in Verdana. The list before `c56bbf13e` does the same (239 and 61 px). A pause of 150 ms anywhere on the way lets the correction be written unseen.
5. The window grows past `MAX_WINDOW_ITEMS` while the reader reads earlier pages, bounded by the conversation's length, and drops back to the bound at the live end.

## Earlier pages are measured as they land

A row taller or shorter than its estimate moves the rows below it when it is first measured, and the virtualizer corrects the scroll by the difference. WebKit takes no such write while the wheel turns, so the virtualizer adds the corrections up (`_holdOffset`) and writes the sum once the reader comes to the top of the list, two frames later (`_flushHoldAtTop`). Measured one by one as the reader came to them, the rows of a page shorter than its estimate brought that top early: the wheel ran on past it for those two frames, and the write pulled the rows back. In a real window of ADE 0.27.12 a sum of -868 px was written at once and the rows went 38 px against the wheel. It showed in 2 of 7 such runs of the list before this change.

The same write can do worse. In review's real-window captures of `390967f84`, which lacks this change, a sum of -854 px was written while the wheel turned in 2 of 3 runs (the third could not be judged). In one, `scrollTop` then stayed at 763 px for 40 s of wheeling, with the top 512 px of the view blank, until the next page landed (pli_272c5b0c). The record shows the write and the stop in one frame. That WebKit's painted place and `scrollTop` parted there is inferred. Whether the list on main can stop so is not known; it makes the same write.

So the list measures the rows above the view before the reader comes to them (`useMeasuredAbove`):

- **Away from the live end**, the rows of a page are measured four a frame while it waits to land (`usePageLanding`). None is measured in the frame it lands in, however near the top the reader is.
- **A row whose height no longer holds**, because the view's width or what the row shows changed, is measured again once it is above the view, four a frame, wherever the reader is.
- **At the live end**, what lands can be a whole window: the one a conversation opens with, or the pages of every agent in a room. Those rows wait, and four are measured in each frame (`ROWS_A_FRAME`), the nearest to the view first. Rows still waiting when the reader leaves the end keep that pace.

In Playwright's WebKit, wheeling without a pause through three pages that each landed 400 ms late, the rows went back 4 times in each of 6 runs before (121 px at most), and never in 6 runs after: 3 in the app's font and 3 in Verdana each time. In review's real-window captures of `244dc6345`, which has this change, one run in light and two in dark showed no pull-back, no stop, and no blank taller than 120 px.

**A window measured in one frame held it.** The first version (`c56bbf13e`) measured the window a conversation opens with in one frame too, and the cost grew faster than the rows did (pli_e67cf4bc). The longest gap between two frames while a conversation opened, in Playwright's WebKit, 3 runs of each, and 11 at 600 for the first and last columns:

| Messages | Before any of this (`01709e823`) | All in one frame (`c56bbf13e`) | Four a frame |
| -------- | -------------------------------- | ------------------------------ | ------------ |
| 100      | 18 to 21 ms                      | 23 to 27 ms                    | 18 ms        |
| 400      | 18 to 25 ms                      | 163 to 240 ms                  | 19 to 23 ms  |
| 600      | 18 to 28 ms                      | 348 to 355 ms                  | 18 to 28 ms  |
| 1,000    | 22 to 26 ms                      | 1,014 to 1,050 ms              | 18 to 26 ms  |

With the later changes to `measure-above.ts` below, 10 runs of each in turn with the list before any of this gave 19 to 34 ms before and 19 to 31 ms after at 600, and 19 to 24 ms and 19 to 31 ms at 1,000, where one more run after took 116 ms, unexplained.

A window holds 600 at most at the live end (`MAX_WINDOW_ITEMS`). It was not measured in the installed app.

**A short last row went uncorrected.** A reader who waits at the very top for a page has the room above the first row there. The page lands above that row, so its last row, when shorter than the room, starts inside the view. The virtualizer corrects a first height only for a row that starts above the view's top, so the error of that row's estimate moved the rows being read against the wheel: 16 px once in a real window, and 10 px in 14 of 14 runs in review (pli_67f729ff). Main does the same. The first height now counts from the room's lower edge, where the reader's rows begin (`judgeHeight`). With pages that end with a one-line reply, the rows went back at both landings in 4 of 4 runs before and in 0 of 10 after, half of them in Verdana.

**A height outlived what it was measured of.** A row's height was kept by the row alone. In a room, the items of other agents can land between rows already measured, and the row after such an item gains a speaker line. The list trusted the height from before, so the row was corrected as the reader came to it. While the wheel turns, the virtualizer holds such corrections back and writes them once the wheel rests, and in the app's WebKit that write drops the first event of the next flick: one step of the scroll is lost. In one real-window run of `dd38bd805` through a room of 871 items, 48 rows grew by 34 or 50 px so, all of them measured before the other agents' items had landed (pli_b8625522).

A height now holds only for what the row showed as it was measured: its marks, and whether it names its speaker (`rowRoom`). A row that shows something else is measured again as one never measured is, at the same pace.

A mounted row was at first left out of that: its new look was recorded, and its height was left to the browser, which tells of it before the paint. But the items of several agents can land in more than one commit of the same frame, and a later one can unmount the row before the browser tells. The row then kept the height from before as the height of what it shows now. A mounted row that a commit changed is now measured with that commit (`measureNow` in `growth-in-frame.ts`), and once it unmounts it is measured again, since what the commit brought can still have been opening its space. The checks in Playwright's WebKit did not reproduce this order, with 2, 4, or 6 agents joining, so `apps/ade/test/measure-above.test.ts` holds the decision instead.

**A row named its speaker later than its height was trusted for.** A speaker line shows only once the project's list of agents names the agent, and that list can arrive after the conversation. Until then a change of speaker counted as shown while nothing showed, so a height measured without the line was trusted as one with it. In one real-window run with the two fixes above and a slow start, the names came 7.4 s after the first row was measured, and 367 rows were corrected during the wheel: 362 by 34 px, the height of a speaker line, and 5 by 50 px, a speaker line and the room above it (pli_b8625522). The rows and `rowRoom` now both take the lines that show from one place, `namedChanges` in `apps/ade/src/features/conversation/model/room.ts`, so a row whose name arrives is measured again before the reader comes to it.

Some rows had not changed at all. A row's box on screen is read from where the row stands, and far down a list it is off by some millionths of a pixel (76.00003 for 76), which counted as a new height. The height is now rounded to the 1/64 px the browser lays out in.

**A height outlived the width it was measured at.** The lines of a row break elsewhere once the window is wider or narrower, but only a page that waited to land had its heights measured again. The rows already in the list kept the heights of the old width, and each was corrected as the reader came to it. In Playwright's WebKit, with the window made 820 px wide from 1,200, a reader who then wheeled up saw rows go back up 2 or 3 times a run, by 23 to 149 px, on main too (pli_e2c8fe42).

A height now holds only for the width of the view it was measured at (`useViewWidth`), in the list and in a page that waits. A new width takes every height at once, so the rows above the view are measured again four a frame, the nearest first, also away from the live end: measured in one frame, a full window laid 292 rows aside at once. A row below the view waits in the same way once a jump down puts it above. The first version (`63b12f9fe`) made only the rows above the view wait, so a jump down after the resize measured 383 rows in one frame, which took 63 to 67 ms in 5 runs; now a frame measures four at most. A reader who wheels up before they are measured still meets the old heights. This was not measured in a real window.

With the fixes before that one, in the release shell in a 1,920 × 985 window on the same room, light, no row was corrected during the wheel in 6 of 6 runs: 3 of fast flicks through up to 1,171 rows, and one each of slow wheeling, a held scroll, and swipes. In the last three the rows moved exactly as far as the wheel did, with no write to the scroll. Dark and a real trackpad were not measured.

**The frame a page landed in was long.** It measured the whole page, 121 to 136 rows. A page now waits beside the list and lands measured (`usePageLanding`). In the release shell, light, fast flicks up the same room at 1,920 × 983, the longest frame within 400 ms of a landing (pli_3376eb5c):

| List                                    | Runs | Pages | Longest frame at each page |
| --------------------------------------- | ---- | ----- | -------------------------- |
| `7c3bb3ec3`, pages land as they come    | 6    | 7     | 32 to 60 ms, median 46     |
| Pages wait, and the scroll is distances | 8    | 12    | 19 to 36 ms, median 23     |

A reader within one viewport of the top still got the page at once, unmeasured. At `c3161ddf0`, in the release shell, light, fast flicks up the same room mounted 256 rows in one frame of 103 ms and 166 rows in one of 65 ms (one run, pli_efba0c62). Such a page now lands with the rows measured by then, four a frame and the nearest first, and the rest land as the reader comes to them (`pageStep`).

For a time no more rows landed than left eight above the view. A reader who wheeled faster waited at the very top. In Playwright's WebKit, reading 14 pages that each come at once took this long, one run per cell except the last row, which had three:

| Wheel                                 | `c3161ddf0`, whole pages | `1cc31433b`, measured parts | `af50adcdf`, eight rows at a time |
| ------------------------------------- | ------------------------ | --------------------------- | --------------------------------- |
| 240 px, about 4,900 px a second       | 40.9 s                   | not measured                | 43.1 s                            |
| 240 px, about 14,000 px a second      | 12.9 s                   | 13.4 s                      | 15.2 s                            |
| 1200 px, as fast as the wheel is sent | 5.1 to 5.5 s             | 7.2 to 7.4 s                | 11.6 to 11.7 s                    |

**Eight rows at a time laid the view out far more often, and could show it blank.** In the release shell, a steady made scroll of about 6,000 px a second went up the same room, light and dark (pli_10ab89d2). `cff7cc87f` is on main and lands a page whole. `032b46998` had the limit. `712d6a16c` lands every measured row at once:

|                                               | `cff7cc87f` | `032b46998`    | `712d6a16c` |
| --------------------------------------------- | ----------- | -------------- | ----------- |
| Runs                                          | 12          | 27             | 35          |
| Landings a run                                | 13          | 138            | 26          |
| Frames with a landing over 25 ms              | 83 of 156   | 3,632 of 3,726 | 905 of 910  |
| Longest frame with a landing                  | 39 ms       | 214 ms         | 39 ms       |
| Landings after which over 120 px stayed blank | 0           | 13             | 0           |
| Other frames with over 120 px blank           | 0           | 4              | 1           |

A landing lays every row in view out anew, and that frame takes about two refreshes. The scroll thread goes on by 100 to 200 px meanwhile, to rows that are mounted and not yet painted. The limit is gone. The blank was rare: 12 of the 27 runs were taken in turn with those of `712d6a16c`, and only one of its 13 blanks fell in them, so those runs alone would not show the difference. The cause of the five blanks that followed no landing, 182 to 634 px, is unknown. In Playwright's WebKit, reading up 5 pages at 120 px a frame, they landed 243 times with the limit and 10 without. They land 5 times since the list asks from farther away (pli_00f45035).

### What a reader meets at the top

**A page lands under a running wheel only once the scroll has stopped at the top.** In WebKit the virtualizer holds its writes for 150 ms after each wheel event, and ends the hold early only where the element reaches its top, two frames later (`_holdAtTop` and `_flushHoldAtTop` in `@tanstack/virtual-core` 3.22.2). A write while the element moves would show the rows away from their place for about two frames. So a reader who wheels past the loaded rows runs into the top and stands there until the page's room is written. In the same runs every landing was at the top:

|                                          | `cff7cc87f` | `032b46998` | `712d6a16c` |
| ---------------------------------------- | ----------- | ----------- | ----------- |
| Stops at the top a run, wheel still sent | 13          | 137 to 138  | 26          |
| Longest stop of a run, median            | 69 ms       | 78 to 79 ms | 65 ms       |
| Longest stop of all runs                 | 70 ms       | 227 ms      | 100 ms      |

`712d6a16c` stops twice a page where main stops once: the rows measured by then land first, and the rest at the next stop. A reader whose scroll rests before the top does not meet this, since the page lands at rest. What a trackpad's momentum does at such a stop was not measured, and whether it is the hitch the owner sees is unknown (pli_60caf0c9).

**The second stop came from asking too late.** The list asked for the next page at 3 viewports from the first row, and a reader at 120 px a frame was at the top before its rows were measured, four a frame. Away from the live end it now asks at 8 (pli_00f45035). These are the stops at the top in Playwright's WebKit, three runs of 20 s a cell in light and three in dark, at 700 px high, with pages that take 60 ms to come:

| Wheel sent                                 | `b68dd071f`, main | `ec33cc3b5`, asks at 3 | Asks at 8     |
| ------------------------------------------ | ----------------- | ---------------------- | ------------- |
| 120 px every 16 ms, no rest                | 6 to 7            | 12 to 13               | 6 to 7        |
| Flicks from 200 px, 150 ms of rest between | 2 in each run     | 1 to 3                 | 0 in each run |
| Flicks from 110 px, 80 ms of rest between  | 1 to 2            | 1 in each run          | 1 to 2        |

No run had over 120 px of the view without rows, a row that went back up, or a frame over 50 ms. The wheel was made, so a trackpad's momentum was not measured, nor was the release shell with this reach.

One stop a page stays for a wheel that never rests, whatever the reach: under it the virtualizer writes only at the top. A wheel that rests for 150 ms lets the page land unseen before that. At the live end the reach is 1.5 viewports, because at 8 a conversation of short replies loaded 1 page as it opened in a view 700 px high and 2 at 1,100 and 1,500 px, one run each. The price is paid by each reader who scrolls up a little from the live end: pages are asked for one after another until 8 viewports lie above them, none to four pages of 100 items they may not read. In review, over the 20 of 579 real conversations on one Mac that hold 200 items or more, with the list's own estimates of height, this is how many pages were asked for after leaving the end of a window of one page (pli_47d28d90):

| View     | None | 1 page | 2 pages | 3 pages | 4 pages |
| -------- | ---- | ------ | ------- | ------- | ------- |
| 700 px   | 17%  | 81%    | 2%      | 0%      | 0%      |
| 1,100 px | 4%   | 31%    | 62%     | 3%      | 0%      |
| 1,500 px | 1%   | 12%    | 37%     | 48%     | 3%      |

At a reach of 3 viewports no more than 2 pages were asked for: at 700 px none, at 1,100 px one in 47%, and at 1,500 px one in 79% and two in 1%.

**Landing whole has a price: a fast wheel up shows the view without some of its rows more often.** In review, five pages were read up in Playwright's WebKit in 8 runs a cell, about 180 to 410 frames a run. These are the frames with more than 100 px of the view without rows, over all 8 runs (pli_ac1ea6c6):

| Wheel an event | `9d297b32a`, eight rows at a time | `712d6a16c`, whole |
| -------------- | --------------------------------- | ------------------ |
| 300 px         | 0, and 0 in a second series       | 0, and 1           |
| 600 px         | 5, and 3 in a second series       | 21, and 22         |
| 1200 px        | 0                                 | 11                 |

The longest strip was 556 px at 600 px an event, and the whole view, 651 px, at 1200 px. The reader also gets to the first row sooner, at 1200 px in 2.1 to 2.8 s against 3.7 to 4.4 s, so more rows pass in each frame. How much of the price that explains was not measured, nor whether a reader sees these frames. In the release shell, at about 6,000 px a second, 1 frame of 35 runs had over 120 px without rows on screen. Faster wheels there, and a trackpad, were not measured, and whether these frames are the hitch a trackpad shows is unknown (pli_60caf0c9).

That showed a second cause of a move. The room over the first row, 62 px, closed when the last page had been read. While that page still waited, this pulled the rows of a reader at the top up by 62 px. Before, the page landed in the same commit, and its landing hid the change. The room now closes when the conversation's first row is in the list.

**The virtualizer's own measure gave wrong heights.** It rounds a row that mounts to whole pixels, half a pixel on each of 600 rows, and answers a row it already knows with the height it had, so a row laid aside to be measured again was not. A row is now read as it is laid out (`useGrowthInFrame`). In Playwright's WebKit, a wheel through a full window of 600 rows changed the list's length by 54 px in the app's font and 42 px in Verdana before, and by nothing after. With two agents joined it was 665 and 653 px before, and nothing after. Each was run once after the change and at least once before it.

A closer estimate is not the fix. One was tried and removed on 2026-12-23: it repeated the style sheets' sizes, the shapes of Markdown, and WebKit's line breaking in a second place, took five commits to follow them, and missed again with another font.

## A place told from before the write

The app's WebKit scrolls on a thread of its own, so for a moment after the list writes the scroll, the page and that thread each know something the other does not (`distanceScroll`).

- **The page has not seen all of the wheel.** A place written then undoes that part. In a window of the app's web view, 19,200 px of wheel with 63 writes lost 752 to 848 px in 3 of 3 runs written as places, and nothing in 3 runs written as distances.
- **The thread does not have the write yet.** When a flick starts about 20 ms after the write, the thread first tells the old place moved by the wheel, and the new one a frame later: 119, 6691, 130, 6758 px in one run. The list took that word and unmounted the rows being read, up to 333 rows changed at once, and the view stayed without rows for 63 to 85 ms. This is the blank a landed page could show.
- **The page tells a place past the end.** When the window grows with the view at the end, the browser holds the view at the new end, and the page still tells the old place. The view goes to the end in that frame (`useEndInView`), and a distance counted from the place told takes off once more what the browser had. In review's real window, a reader who wheeled up right after a window was widened went 127 px too far in 6 of 6 runs, 3 light and 3 dark, with one or two frames blank for 243 px (pli_6fff4077). So a distance is counted from inside the element's ends. The virtualizer is still told the place as it is, since it holds its writes while the view is past an end, so it can write that place back, with a row's change of height beside it. So what the page told past the end is taken off that place, until the next place is told: with only the start inside, a row above that was measured then moved the view 127 px too far down in 4 of 4 runs in Playwright's WebKit (pli_5924fcb1). A second write before the next place is told is counted from where the first one ends, since the page still tells the old place. Only what was told past the end is taken off. The virtualizer also keeps a place past the end by itself, when a row above grew and the element is not yet as tall, and that part belongs to the reader: an earlier form of this change cut the kept place off at the end, and the rows of a conversation with joined agents then opened 15 px away from their place in 24 of 24 runs. The real window has not been captured with this change yet.
- **The thread has the write, and rests a part of a pixel off it.** The element rests on whole pixels. In a list that became shorter with the write, the place from before counts as the end too, and was then nearer to the place told than the write's own end. The distance was added a second time, and the rows went down and up. A place less than 1 px from where the last write ends now has that write (pli_8a5ecaca).
- **The browser cuts a write off at the end.** A reader leaves the live end of a growing reply, a page is asked for, and they are back at the end when it lands. While their wheel runs, the virtualizer holds the page's height back. When the reply then grows, it lets the height go and writes the whole way to the new end, but the element is not yet that long, so the browser stops the write at the old one. The list writes again in the same commit, once the element is long enough. The part cut off was counted as still to come, so this second write came out as 0 px, and the view stood 4,655 to 5,113 px above its end in review (pli_47d28d90). A write is now remembered only as far as the element could go when it was made. In Playwright's WebKit, light, with views of 700, 1,100, and 1,500 px and 3 runs each, `2413c2e7b` stood 4,507 px above the end in the first frame after the growth in 9 of 9 runs, and this change kept the end in 9 of 9. In that scene the view was back at the end by the third frame; in review it could stay away. Neither a real window nor the installed app was measured.
- **At the live end, the thread tells again the place the list just moved the view from.** Read as a reader's scroll up, it ended the list's own scroll and the following with it (`readersScroll`). Orin found it in an emulation (pli_e70f1bdd). In windows of the app's web view at `00d0c257c`, with the wheel at the end and nobody scrolling up, a growing reply lost the live end in 17 of 35 runs and arriving tool lines in 15 of 35; the view stopped up to 62 px above its end, and the old place was still read for four frames on a busy Mac. A view told at a place it was just moved from now stands where it was moved to. That holds for four frames (`FRAMES_TOLD`), counted from the last scroll that told the place, because while the list writes in every frame the same old place is told again and again. In a later series on a quieter Mac the code before lost the end in 5 of 35 and 3 of 34 runs, and this one in 1 of 35 and 0 of 35. That one run was off the end for one sample, 22 px, as the reply grew, and came back by itself. No old place was told in it, and its cause is not known.

At the live end, place alone cannot tell that old place from a reader who scrolls up by exactly as much as the list just moved. A wheel that turns up can, so the places kept until then are dropped (`turnedUp`), and the reader has scrolled up with it, before any place tells so. Without a wheel, as with the scroll bar, they leave the end with their next scroll, or once the four frames have passed.

While a tool line opens, the list leaves a place in every frame, and a slow wheel up often met one of them. In Playwright's WebKit, with 40 runs each of 1 px and 3 px a wheel event, the median time from the first wheel up until the list stopped following was 82 and 65 ms at `d76e7b66a`, 125 and 95 ms at `68373d3b9`, and 83 and 63 ms with the wheel read. An old place was read for the reader's in 33 of the 80 runs at `68373d3b9` and in 1 of 80 after. The slowest runs are not from this: 417 ms at `d76e7b66a`, 430 ms at `68373d3b9`, 347 ms after. In a traced run the wheel events came, and the page went on telling the list's own place for as long as the list wrote in each frame, then told all of the wheel at once. A real window, a trackpad, and the installed app were not measured (pli_841d6118).

**A shorter list takes the view up by itself.** When the window is full, an arriving row drops the oldest one, and for a moment the list can be 2 or 3 px shorter than when it last wrote. The browser holds the view at that end. The list then wrote itself to the same end, which moved nothing, and kept its place from before, 2 or 3 px lower. Once the next row made the list longer, those pixels read as a reader's scroll up: the list stopped following, "Jump to latest" showed, and later items were not taken into the window. The place a write starts from is now no farther than the end as it is then (`readersScroll`). In Playwright's WebKit, with 580 items, 450 more 20 ms apart, and every frame held for 25 ms, the list lost the end in 4 of 4 runs at `1789506b9` and in 0 of 4 after. With 580 items and 300 more at the gaps of a real session, one, four, and eight agents at once and rests cut to 200 ms, `main` at `c27892985` lost it in 3 of 6 runs, by another cause that is not in this list (the virtualizer's own following reads a place one write old), and this code in 0 of 6. What made the list shorter in that moment was not identified (pli_6dc92ac6).

**The list's own corrections take the view up too.** As rows above the view are measured, the virtualizer corrects the scroll by what each became, one write a row: -14.7, 27.8, and -19.1 px in one traced frame. At the live end the browser cuts off what goes past the end, so the ones that go up are left over, and the view stood 7 to 18 px above its end with nobody scrolling. `useEndInView` read that as a view that had left. What the corrections took the view up is now kept beside its place (`placeKept`), until the reader scrolls up or the list goes to a place it was asked for. Orin found it in review of `8c40b2b7f`, where tool lines and mixed items ended the following of a full window (pli_65fad472). In Playwright's WebKit, onto 580 items, with every frame held for 25 ms or not at all, the end was lost in 14 of 24 runs at `8c40b2b7f` and in 0 of 24 after: 4 runs each of 160 tool lines, replies, messages, and a mix of them 20 ms apart, and 8 more of the mix.

**A slow wheel up did not leave a list that writes in every frame.** WebKit drops a wheel that meets a write in the same frame. In a traced run, 30 wheels of 3 px reached the page, and the view stood at its end at each of them. So no place could tell the reader's scroll, and they were held there. A wheel up that is the list's now counts as their scroll before a place shows it, and the list stops writing, so the next wheel moves the view. If the view still stands at the end once the scroll has ended, it follows again. A wheel that goes more sideways than up counts only once a scroll shows it, since a swipe can stay with code it brought to its edge. With 25 or 40 wheels of 1 or 3 px, 30 ms apart, while items arrived every 20 or 100 ms, the reader left the end in 39 of 56 runs at `8c40b2b7f`, some of them by the defect above, and in 56 of 56 after, each at the first wheel. A trackpad was not measured, nor was the scroll bar, which sends no wheel.

A wheel back down takes that word back, unless a scroll has shown the reader going up. The first version, `e5275ddf0`, did not hear it. A reader who wheeled up a little and back down to the end while a row was still opening read as one going up, and the row left them behind. Orin found it in review (pli_65fad472). In Playwright's WebKit, onto 100 items with one more every 1.5 s, a wheel of 1 px up and three of 120 px down came back to the end and stayed in 1 of 10 runs at `e5275ddf0` and in 10 of 10 after.

Coming back is still harder while items arrive fast. A row that opens moves the end in each frame, so a wheel to the end can stop short of it. After 20 px up, three wheels of 120 px down, with an item every 100 ms, came back in 2 of 10 runs, and in 0 of 10 at `e5275ddf0`. In Orin's runs `8c40b2b7f`, which was slower to let the reader leave, came back in 9 of 10. After three wheels of 1 px up, six of 400 px down came back in 10 of 10. In Orin's runs, "Jump to latest" did in 16 of 16. This is a known limit, not mended here.

Only a wheel that turns the list itself up says so. A wheel is heard at the list also when a block inside it takes it, and wide code takes a swipe along it whole, the slight rise of the swipe included. In Playwright's WebKit a wheel of 20 px sideways and 1 px up over such code moved the code by 200 px and the list by 0. Dropping the kept places at any wheel up therefore ended the following with no scroll of the list. In review, with old places told a frame late, `9d297b32a` lost the end in 4 of 4 runs of a growing reply and stayed 758 to 856 px above it, since a reply that goes on growing never lets the view rest at its end (pli_59064110). `wheelTaker` (`wheel-taker.ts`) now asks, from the pointer out to the list, whether a block has room to go either way by the wheel. The first one that has takes the wheel, as the browser gives it. It is asked only while the list does not know yet that the reader went up, so a wheel away from the live end reads no layout.

On macOS the page hears a wheel only after the scrolling thread has moved the block by it: code 100 px from its start stood at 80, 60, 40, 20, and 0 px as five wheels of 20 px were heard. Judged by the place read then, the wheel that brought the code to its start had no room left and read as the list's. In review, `e0a81626a` lost the end so in 6 of 6 runs and stayed 775 to 827 px above it (pli_90a9c74c). A block is therefore judged also by the places its own scrolls told, and a place it has left counts for two more frames (`FRAMES_TO_ARRIVE`). The check for this swipes the code exactly to its start, again and again. Playwright's WebKit on Linux does otherwise: the page hears the wheel first, and the block then moves over two frames. So the check waits until the code stands still before it reads its place or wheels again. Before it did, it wheeled on over code already at its start, which scrolls the list, and all 4 cases of this check failed in the one run on Linux (ADE run 51626731728).

The rule matched the browser in 40 of 40 cases of sideways, upward, and slanted wheels over wide code, tall code, and text, one run each. It was asked at the first of ten wheels, heard after that wheel had moved the block, and each block had either far more room than one wheel takes or none. So those cases say nothing of the wheel that reaches an edge.

A trackpad's swipe can stay with the block it began on after the block has reached its end. The page is not told so, and once the two frames have passed the list reads such a wheel as its own. It drops the kept places then, but ends the following only when the wheel goes more up than sideways. So it does over a block at its edge that keeps its wheels to itself (`overscroll-behavior: contain`); no style sheet of the app was found to give the list such a block. Whether that happens in the app, and whether a real swipe along code carries a rise to the page at all, is not known.

A reader whose wheel takes them back to where the write started stands at the same place as one whose thread does not have it, and no scroll follows to tell them apart. So once the write has had its two frames and one more has told nothing new, a place read with a distance still to come is read again as the element has it. Without that, a part of a page landed above a reader wheeling at the top, the list stood at the place it had written, and no earlier page was asked for again: 13 of 40 runs with real wheel events in Playwright's WebKit at `1cc31433b`, and none of 40 after (pli_e6211574). In 6 runs of 2400 or 1200 px a wheel event, no frame at the top was without rows. A real trackpad, dark, and the installed app were not measured.

Until that second reading, both places are possible, so the rows at both are mounted: those of the place read in the flow, and those of the place told at their own positions beside them (`told-place.ts`, `rowLies`). Without them a page that landed whole above a reader who wheeled 2400 px a frame left the top 112 to 337 px without rows in 24 of 129 frames, in 3 of 3 runs in Playwright's WebKit, and in no frame of 3 runs with them (pli_10ab89d2).

In the runs of the table above, the list before lost 11 px of the wheel at 1 of 6 writes and unmounted the rows being read after 1 of 7. The list after lost none at 9 writes and unmounted them after none of 14, though the thread told an old place after at least 7 of those. The wheel at 1 write before and 5 after could not be judged: the reader turned or stood near the top. Dark, a real trackpad, and the installed app were not measured.

## The record of a move

A jump that shows only now and then cannot be found from test scenes alone, so the app records each move of the view that no reader made, on this computer, when it happens (pli_78793133). It records and corrects nothing.

- **What counts.** In each painted frame that changed, a row that both frames show should have moved by the reader's own scroll and by nothing else. The rest is the jump: the row's move on screen, plus the scroll place's change, less the part the virtualizer wrote. A jump of 2 px or more is recorded. At the live end the view follows what arrives, so there a frame that carries the rows up by 32 px or less, one line of text, is following and no jump. Frames within 150 ms of each other are one move, and one move covers at most about a second.
- **Reading.** `useViewMoves` (`apps/ade/src/features/conversation/view/view-moves.ts`) reads where the mounted rows stand after a frame painted, and only while the view scrolls, receives rows, or changes size, and for 200 ms after. A scroll or a new size is read in the frame that shows it, so rows that twitch for a single frame are recorded. It writes nothing to the page. `ViewMoves` (`apps/ade/src/features/conversation/model/view-moves.ts`) judges the frames.
- **Where it is kept.** The shell appends JSON lines to `view-moves.log` in the [host state directory](../ade-session-host-protocol.md#host-state-directory) (`apps/ade/src-tauri/src/view_moves.rs`). The interface gathers moves for one second and sends at most 64 in one call. Several apps can share one state directory, so a shell holds `view-moves.lock` while it writes and counts the file's size anew each time.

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

**Failure.** A move the shell could not write is counted and reported by the next call that succeeds. A log with no lines means that no move was recorded, not that the view never moved; the limits below say what it misses.

**Limits.**

1. A change inside a row whose top stays in place is not seen, and neither is a row in mid-view that grows and pushes only the rows under it.
2. A frame that shares no row with the one before it cannot be judged. `unreadFrames` counts those frames.
3. The scroll thread's own movement that a scroll write discards is not seen on its own.
4. A smooth scroll the interface starts, or one that focus causes, counts as the reader's.
5. While the view rests, a scroll that a script writes late in one frame and takes back in the next is not seen: the browser tells of a scroll only in the frame after it.
6. At the live end a frame that carries the rows up by more than 32 px is recorded, since a reader sees it as a step. Until ADE 0.27.19 a row took its space in one frame, so every arrival taller than that was one: 377 of the 410 moves recorded in that version (pli_36f9d5bb). A row now opens its space over `enter`, so a tall one, or one whose frames came late, can still be recorded.

## The record of a scroll

Wheel events made by a program arrive late by themselves, so they cannot show whether a flick on a trackpad glides. The app therefore records the owner's own scrolls as they happen, whatever else the Mac is doing (pli_b0ee672f). It records and corrects nothing.

- **What the display showed.** The shell reads it in its own process (`apps/ade/scroll-frames`). On macOS WebKit keeps the page's layers in the app, and the layer named `scroll container` stands where the page is scrolled. From the first wheel event until 400 ms after the last, each frame reads that place, when the frame was due, how long the app's main thread left the display waiting for it, and the CPU time the app and the page's process used and waited for since the frame before. Each wheel event is kept with its age: from when the system made it until the app took it.
- **What the page did.** `ViewWatch` (`apps/ade/src/features/conversation/view/view-moves.ts`) already reads each painted frame of a scroll. `PageScrollRun` (`apps/ade/src/features/conversation/model/page-scroll.ts`) gathers those frames and the wheel events the page took, also until 400 ms after the last one, so a reply that grows meanwhile neither holds a scroll open nor joins two.
- **Where it is kept.** The shell appends one JSON line for each to `scrolls.log` in the [host state directory](../ade-session-host-protocol.md#host-state-directory) (`apps/ade/src-tauri/src/scroll_record.rs`), off the main thread, under `scrolls.lock`. The two lines of one scroll are matched by the time of day.

| Event          | Fields                                                | Meaning                                                                                                                                              |
| -------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| every event    | `appVersion`, `startedAtMs`, `uncounted`              | The app's version, the time of day of the first wheel event, and the frames and wheel events past the 2048 kept.                                     |
| `scroll.shown` | `refreshMs`                                           | The time from one refresh of the display to the next.                                                                                                |
|                | `wheels`: `atMs`, `ageMs`, `delta`, `momentum`        | When the app took a wheel event, its age, its distance, and whether the system made it after the fingers had left.                                   |
|                | `frames`: `atMs`, `lateMs`, `top`                     | When a frame was due, the time from when the frame before was due until the main thread came to it, and the place shown.                             |
|                | `appCpuMs`, `appWaitMs`, `pageCpuMs`, `pageWaitMs`    | CPU time of the app and of the page's process since the last frame, and time their threads were ready without one; `null` when it could not be read. |
| `scroll.page`  | `wheels`: `atMs`, `ageMs`, `delta`                    | When the page took a wheel event, its age, and its distance.                                                                                         |
|                | `frames`: `atMs`, `paintMs`, `top`, `written`, `list` | When a frame had painted, the time from its first script, the place, the part the list wrote, and the list's height.                                 |
|                | `rowsBefore`, `rowsAfter`, `mounted`                  | Rows that joined the window at either end, and rows the frame mounted.                                                                               |

**What it tells apart.** A frame that stands still between two that move is a hitch. The input was late when no wheel event came or its age is high; the app when `lateMs` rises above the median of the same scroll, or when `paintMs` or CPU time is high; the Mac when threads waited for a CPU. The median is taken off because the display link may call a free main thread up to one refresh after the refresh it names, by about the same time all through a scroll; what sets that time is unknown. A thread that is late by the same time in every frame is therefore not told from the link's own delay. A frame after refreshes the thread missed has all the time it missed on top: the link drops them and names only the newest. A `null` rules nothing out. A hitch that none of them explains is unknown.

**Privacy.** Every field is a number, or the one flag `momentum`. The shell refuses any other field from the page, so no conversation text or identifier can reach the file. Nothing sends the file anywhere.

**Failure.** A window whose view or wheel events the shell cannot reach prints `scroll_unwatched` and leaves no `scroll.shown`. A line that cannot be written prints `scroll_unwritten`, and the page's `scroll.page` is refused under the same code. A missing line means the scroll was not recorded, never that it was smooth.

**Limits.**

1. The place is the one the app gave the display. What the window server did with it afterwards is not seen.
2. The first frames of a scroll, before a layer has moved, hold no place and are not kept.
3. CPU time is of a whole process, so it names no function. The page's frames say which work ran.
4. The layer's name is WebKit's own. A WebKit that names it otherwise leaves no `scroll.shown`, and other platforms leave only `scroll.page`.
5. A scroll of another list in the window leaves a `scroll.shown` without a `scroll.page`.
6. A display that lowers its own refresh rate leaves a longer time between two frames, which reads as `lateMs` though the thread was in time.

## Checks

`check-main-area.mjs` brings tool lines, replies, messages, and a growing reply to the live end, one by one and in a burst, and fails when a row already there comes down more than 1 px between two painted frames. The code before `1d97306ec` fails it. Rows laid aside are not counted. It holds one tool line, one reply, and one message at the start, a quarter, half, and the end of their entrance, and fails when the rows before have not risen by the arriving row's height at that moment, within 1 px, or are not on their way halfway through (`apps/ade/scripts/live-end-arrivals.mjs`); a row that takes its space at once fails it. It grows a reply halfway through its entrance, and fails when the row does not take that growth then, or takes any in the frame the entrance ends; the row of `1e4e5354b` fails it. It does the same with a speaker's line that joins the reply halfway, which the row of `00d0c257c` fails. It tells the page, a frame after each of the list's writes, the place the view stood at before, while a reply grows or tool lines arrive, and fails when the view then leaves its live end; the list of `00d0c257c` fails it. In the same scenes a swipe along wide code with a slight rise must leave the view at its live end, which the list of `712d6a16c` fails, and a reader who scrolls up 1 px a frame must leave it (`apps/ade/scripts/late-place-checks.mjs`). It lands a page while a reader who is back at the live end still wheels there, grows the reply once, and fails when the view stands more than 4 px above its end in any of the next 30 painted frames, or shows no row; the list of `2413c2e7b` fails it (`apps/ade/scripts/returned-end-checks.mjs`). It brings a tall reply 80 to 130 ms after a scroll, and fails when any commit then makes the list shorter; the list of `4fbb2f82e` went 2,810 px back there in 25 of 25 runs. It also types into the message box, and fails when the room between the newest row and the box changes by 1 px in any frame. It brings another agent's reply in before the newest row, at the end and below a reader, lands the last page under a reader at a loaded end, and takes one page through seven endings that replace the last items. It wheels up from the end while a reply grows each frame, and fails when the view is then less far above the end than was wheeled; the list of `d778de4d0` fails it. It scrolls up by 1 px a frame inside the page too, since wheels sent to it reach it several at a time, and fails when the view is ever taken back down; the list of `4fbb2f82e` fails it. It brings 160 items onto 580 with every frame held for 25 ms, and fails when the view stops following with nobody scrolling, or still follows after five wheels of 1 px up (`apps/ade/scripts/live-end-full-window.mjs`); the list of `8c40b2b7f` fails each in 8 of 8 runs. As a row starts to open, it tells the page of a wheel up and one back down that move nothing, as when the browser drops them, and fails when the view then stops following; the list of `e5275ddf0` fails it in 12 of 12 runs. It nudges the view up 2 px, and fails when it does not follow the end again once at rest. The list of `870606fc8` fails the join at the end, the last page, and the endings. It grows a reply by a line every 200 ms, and fails when a line leaves the view more than 1 px above the end; the list of `aa642a150` fails it. It grows a reply over a tool line by a long text at once, and fails when the line comes down more than 1 px; the list of `390967f84` fails it. It makes the window shorter while a reply grows, and sends a message from several pages up a full window, arriving after the jump and between its start and the commit that makes it (`apps/ade/scripts/live-end-sends.mjs`); the list of `4fbb2f82e` fails the second.

It opens a conversation in the app's own pane too, with a first window that lands before the wait is named and after. It fails when "Opening the conversation" stays over the messages, when "Jump to latest" shows in any frame, when the newest row is more than 1 px from its place in a frame that shows the list, or when an earlier page is asked for (`opening-checks.mjs`). The list of `b1dd4e556` fails it. It does so once more with each row 0.6 px taller, which the list of `ef9b068aa` fails. It also opens one that two agents had joined, whose attach repeats a growing reply before the lead's page lands and then theirs, and fails when a frame shows fewer rows than the conversation opens with or a row away from its place; the pane of `1cc31433b` fails it.

It reads back through a history too: it wheels up without a pause through pages that land late, through such pages that end with a one-line reply, through a full window whose rows are measured, and through one that two agents then joined, each in the app's font and in Verdana. It fails when a row goes back up more than 1 px between two painted frames, or when the length of a list whose rows were all measured changes (`apps/ade/scripts/reading-checks.mjs`, once `apps/ade/scripts/page-settle.mjs` finds the page at rest). It fails too when one commit mounts more than 26 rows; the list of `c3161ddf0` mounts 104 to 106 as a late page lands. It also brings a page while the wheel runs more than one viewport from the top, and fails when the page lands before the wheel rests, when it does not land then, or when a row goes back up as it does; a list that lands every page at once fails it. It also fails when a second page is asked for while the first one waits, and when 5 pages that come at once do not land once each for a reader who scrolls on at 120 px a frame; the list of `9d297b32a` fails that with 243, and that of `ec33cc3b5` with 10. Both the reader and the measuring go by frames there, so a slow machine changes neither. The page scrolls itself in that check: a wheel sent from outside waited more than 150 ms between two events on a loaded machine, which is a rest. A reader who wheels to the start fails the check by standing still for 1.5 s, not by a number of wheels: at `af50adcdf` CI sent all 1000 it allowed before the machine had drawn the frames the pages land in. It sends a message from the first row of a history of 14 pages, and fails when a frame shows no row or the view does not rest at the live end. The list of `a1cd80e68` fails it. It presses End, and Command with the down arrow, from the start of a full window that two agents then joined, and fails when the view does not rest at the live end; with the keys left to WebKit it fails, 77,831 to 92,804 px short in 6 of 6 runs. The list of `aa642a150` fails the first in both fonts, the list of `c56bbf13e` the second, and the list of `dd38bd805` the full windows, by their length.

It makes the window narrower and then reads up (`apps/ade/scripts/resize-checks.mjs`): through a page that waited meanwhile, and through a full window whose rows were measured before, from the live end and from partway up. It also jumps down past the rows of the old width from near the start. It fails when a row goes back up, when the list's length changes, or when one frame measures more than four rows of the full window. The list of `a1cd80e68` fails the first, the list of `eaf22f6dc` the full window from both places, and the list of `63b12f9fe` the jump. Both files take the reader's moves from `apps/ade/scripts/history-reader.mjs`. The page they drive is `apps/ade/harness/main-area/main.tsx`, and `apps/ade/harness/main-area/read-back.ts` lands its histories.

It opens a full window, and joins the pages of five agents, and fails when one task mounts more than 60 rows, when any row is never mounted, or when the view ends more than 1 px from its end (`opening-checks.mjs`). The list of `c56bbf13e` fails it. It counts rows, not time, so a loaded machine does not decide it.

`list-layer-checks.mjs`, which it runs, opens a conversation that arrives and fails when anything between the scroller and a row could make the list a layer, or when the scroller does not run the arrival. It also fails when the pane is positioned, when the scroller is masked at its live end or a row reaches into the fade's room there, or when nothing fades above it. It checks the causes and measures no memory. The `busy-conversation` scenario of `measure-webview.mjs` measures the memory in the release shell ([performance](../../../../foundation/ade-convention/performance.md)).

`apps/ade/scripts/view-move-checks.mjs`, which it also runs, moves the rows of a resting conversation for one painted frame, at the live end and further up, and fails when that leaves no record or when rest leaves one. It also lays rows aside for one frame with nothing in view moving, and fails when that leaves a record.

`view-moves.test.ts` checks which frames count as a jump and what the page sends; the shell's own tests check what reaches the file. `page-scroll.test.ts` checks what one scroll gathers, and the tests of `apps/ade/scroll-frames` its counting and its CPU times.

No other automated check judges the reader's scroll. The owner judges the list on the installed preview (rule_d098c545). `apps/ade/test/live-end.test.ts` checks the live-end judgment, places told late among it, `apps/ade/test/wheel-taker.test.ts` which wheels are the list's, `row-estimate.test.ts` the estimates, `rows-to-mount.test.ts` which rows mount, which lie aside, and which lie apart at the place told, `row-marks.test.ts` what a row's height holds for, `conversation-room.test.ts` which speaker lines show before and after the list of agents arrives, `apps/ade/test/measure-above.test.ts` that a changed mounted row is measured with its commit and again once it unmounts, as is one that unmounts while it opens, `apps/ade/test/waiting-page.test.ts` when rows of a waiting page are measured and when they land, `first-height.test.ts` from where a first height moves the reader, `apps/ade/test/jump-to-latest.test.ts` which keys make the jump to the end (drawn in the page of `apps/ade/test/empty-page.ts`), `apps/ade/test/shown-rows.test.ts` where a window's shown rows start, `apps/ade/test/page-edges.test.ts` that the list asks for an earlier page as the scroll comes to rest with no scroll event, and `apps/ade/test/distance-scroll.test.ts` that a write keeps the wheel the page has not seen, that a place told from before one or two writes counts what is still to come, that a write the end cut off is written on once the list is longer, that a place at the end of a list that became shorter is taken as told, that a place within a pixel of a write's end has that write, and that a write of the new end, or of the place told with or without a row's change of height beside it, keeps the reader's place while the page tells one past the end.

## Where the code is

`apps/ade/src/features/conversation/view/conversation-list.ts` builds the list and makes the jump to its end, `apps/ade/src/features/conversation/view/end-in-view.ts` keeps the live end in view, `apps/ade/src/features/conversation/view/live-end.ts` judges where the end is and what the reader scrolled, `apps/ade/src/features/conversation/view/distance-scroll.ts` writes the scroll and reads it back, `apps/ade/src/features/conversation/view/told-place.ts` keeps the rows of a place told late mounted, `apps/ade/src/features/conversation/view/wheel-taker.ts` tells whether a wheel is the list's, `apps/ade/src/features/conversation/view/scroll-thread.ts` holds how long the thread that scrolls takes, `apps/ade/src/features/conversation/view/page-edges.ts` asks for pages, `apps/ade/src/features/conversation/view/page-landing.ts` holds an earlier page until it lands, `apps/ade/src/features/conversation/view/waiting-page.ts` decides which of its rows are measured or land next, `apps/ade/src/features/conversation/view/EarlierFailureLine.tsx` keeps the room over the first row, `apps/ade/src/features/conversation/view/shown-rows.ts` finds the first row a window shows, `apps/ade/src/features/conversation/view/growth-in-frame.ts` lays a grown row out in its frame, `apps/ade/src/features/conversation/view/measure-above.ts` paces the rows measured above the view, `apps/ade/src/features/conversation/view/rows-to-mount.ts` names the rows to mount and those aside, `apps/ade/src/features/conversation/view/row-marks.ts` names what a row takes from those around it, `apps/ade/src/features/conversation/view/view-width.ts` tells how wide the view is, `apps/ade/src/features/conversation/view/first-height.ts` judges a first height, and `apps/ade/src/features/conversation/view/row-estimate.ts` estimates a row before it is measured. `apps/ade/src/features/conversation/model/room.ts` names the speaker lines that show. `apps/ade/src/features/conversation/view/Conversation.tsx` and `apps/ade/src/features/conversation/view/Conversation.module.css` draw the rows and place them. `apps/ade/scripts/live-end-checks.mjs` holds the checks at the live end that `check-main-area.mjs` runs.
