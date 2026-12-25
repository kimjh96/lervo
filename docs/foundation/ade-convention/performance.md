# Lervo ADE performance and resource use

Status: `proposed`
As of: 2026-11-30

This part of the [Lervo ADE convention](../ade-convention.md) defines how the ADE uses each resource and how it proves it.

Every resource the ADE uses must be at its best: CPU, memory, GPU, disk, energy, processes, and size. Performance is a release criterion. Each slice measures its budgets, and a regression blocks release unless a reviewed budget revision accompanies it.

## Principles

- **Measure before optimizing.** Each optimization starts from a reproducible scenario and keeps a baseline to compare against, as the [code convention](../code-convention.md) requires.
- **Idle means idle.** With no agent working and no user input, the ADE does no work: no polling, no timers, no animation. Every change arrives as an event.
- **Everything is bounded.** Every cache, buffer, queue, index, and log has a size limit in bytes or items and an eviction rule. A collection whose size grows with use needs both before it lands.
- **Work only for what the user sees.** Rendering, parsing, highlighting, and layout run only for visible content. A hidden or occluded window stops rendering work.

## CPU

- File and repository changes arrive through OS notifications, never through polling. Watchers cover only the paths a feature needs.
- Remaining timers are coalesced and stop when the window is hidden. One timer is exempt: the session-host client's reconnect timer, which runs only while the connection is down, at most every 10 seconds. A hidden window still needs the connection, because the session watch behind desktop notifications runs over it.
- The UI main thread does only input, state transitions, and rendering. Parsing, highlighting, and diffing run in workers or in the session host.
- The session host's async workers never block. Each conversation index reads and writes on its own thread, each PTY writes input on its own thread, and starting a session opens its index and spawns its process off the workers. No lock is held across such work, so one slow start or paste never stalls another connection.
- Input-driven work, such as search and resize, is debounced or throttled.
- React renders follow the data they read. Stores expose fine-grained selectors with stable references, and no context change re-renders a whole feature.
- Animations use compositor-only properties (`transform` and `opacity`), apart from the bounded exceptions [ADE motion](../../specifications/execution/product-surfaces/ade-motion.md) "Performance" lists, such as a status ring's breath. They stop when the window is hidden, when the user prefers reduced motion, and when nothing is working. `platform/visibility` marks a hidden, minimized, or occluded window, and `packages/ui/src/motion.css` pauses every animation while the mark is set.
- The start screen opens with its input card focused, so a person can type at once. The window then redraws the field each time its caret blinks. That redraw is not the ADE's own work, so the visible idle budget applies with no field focused. With the input card focused, the ADE must run no animation and change no DOM while idle.

## Memory

- Caches are least-recently-used by bytes, with a fixed limit per cache.
- Closing a workspace releases its UI state, its decoded segments, and its renderer resources.
- The session host keeps large text as shared byte buffers and offsets, not as copies. Terminal output passes from the PTY to the protocol frame without re-encoding, and the fan-out, the scrollback, and every replay share one buffer per chunk. A broadcast encodes its message once for all subscribers.
- Listeners, subscriptions, and workers are released with their owner.
- No text that differs each time reaches the webview as a script, because WebKit keeps the scripts it ran. The [session-host protocol](../../specifications/execution/product-surfaces/ade-session-host-protocol.md) says how the shell's messages cross instead.
- A soak test opens and closes workspaces and streams conversations for a fixed number of cycles. Memory must return to its baseline within the budget.

## GPU and rendering

- Window glass comes from the platform's native window material, as the [visual language](../../specifications/execution/product-surfaces/ade-visual-language.md) requires. A CSS `backdrop-filter` is costly on the GPU, so it appears only on short-lived overlays and on the reply card and "Jump to latest" that float over the conversation, and never over a terminal. The interface harness measures scrolling with the floating controls.
- When the OS asks for reduced transparency, or the device is in a low-power mode, glass becomes an opaque surface.

## Disk

- Writes are appended and batched. No write happens per keystroke or per streamed delta.
- Segment and log files have a fixed size, and their retention and compaction rules are defined before they land.
- Startup never scans whole repositories. It reads cached state and refreshes it in the background.
- Crash-safe writes use a temporary file and an atomic rename.
- **Build cache.** Every linked worktree of a checkout builds the ADE's Rust code into one directory, `lervo-cargo-target/ade` under the checkout's shared Git directory, through `apps/ade/scripts/shared-target.mjs`; the package's Cargo and Tauri scripts run through `with-shared-target.mjs`. Each conversation's worktree built its own `target` of about 9 GB before, and seven idle conversations held 58 GB on one Mac (2026-12-04). A worktree reuses the dependencies another built and builds the workspace's own crates itself. The main checkout and CI keep `apps/ade/target`, where CI's cache looks, and a `CARGO_TARGET_DIR` already set wins. A conversation's worktree, which Lervo removes when the conversation ends, then holds no build of its own. Every linked worktree then runs the same built binaries, such as `lervo-session-host`, so every command that uses the directory holds its lock (`target-lock.mjs`) for its whole run, build and tests alike: a command run through `with-shared-target.mjs`, and `bundle-app.mjs` and `measure-webview.mjs`, which run themselves again under it. Another worktree's command waits, and a command started under the lock, such as the `tauri build` a bundle runs, does not wait on it again. Cargo's own lock covered only a build, so one worktree's tests could start a binary another had just rebuilt (Orin, pli_49a054d0). The lock is the system's (`lockf` on macOS, `flock` on Linux), released when its holder exits however it exits, so none is left behind or taken over. `tauri dev` holds it while it runs. Cargo hashes the workspace's crates relative to the workspace root, so every worktree builds into the same units and a removed worktree leaves nothing of its own. Cargo also takes a unit as fresh when no source is newer than it, so a worktree ran the code another worktree had built later, and its tests read that worktree's fixtures through `CARGO_MANIFEST_DIR` (pli_7aab8f63). A command that holds the directory therefore first makes it its own worktree's (`shared-target-owner.mjs`): when `.lervo-worktree` names another one, it drops the fingerprints of the workspace's own crates, so Cargo builds them again, and the programs, examples, and bundles put in place to run by name. A script started under another worktree's lock, as an install's build of the tag is, does the same. A build and a measurement that each take the lock can have another worktree's command between them; the measurement then finds no program and asks for the build, where it had measured the other worktree's program before, so run both in one command (`with-shared-target.mjs sh -c '…'`). A worktree on a branch from before this does not write the mark, so its builds are told apart only once it has merged main. What grows is incremental caches and older builds of a crate from other branches, features, or test targets (2.5 GB to 7.4 GB in a day, 2026-12-05). At most once a day, the wrapper prunes the directory under its lock (`shared-target-prune.mjs`; `pnpm --filter @lervo/ade prune:shared-target` by hand): it drops incremental caches untouched for 3 days and older builds of a crate that a newer build of it followed 14 days ago or more, keeping a crate's only or newest build however old, since Cargo rewrites nothing it reuses, then, while the directory holds more than 16 GB, the remaining incremental caches, and then the profiles, which the next build makes again (pli_8be15a11). A build is found with its fingerprint by its hash, since a fingerprint takes the package's name, `proc-macro2`, where the build takes the crate's, `proc_macro2` (Bora).

## Energy

- The ADE follows the platform's power hints. It cooperates with macOS App Nap and pauses background refresh while hidden.
- On battery or in low-power mode, deferred work waits and glass turns opaque.

## Processes, protocol, and startup

- Each host runs one session host and one resident Lervo application process. No action starts a new process, apart from the provider CLIs themselves.
- The protocol uses length-prefixed binary frames. Small messages are batched, and large payloads are compressed only on remote transports.
- The session host sends sequenced deltas, never full state. Each client tracks the last sequence it applied and resumes from it.
- A slow client receives backpressure. The session host never buffers without bound for a client: each subscription has 4 MiB for its session's updates, after which the client resynchronizes, and each connection has 16 MiB for replies and watched statuses, after which it closes and the client reconnects. Every queued message counts its exact encoded size.
- The start screen renders from cached workspace state and refreshes after first paint. Features and their code load on first use.

## Size

- The UI bundle and the session host binary have size budgets that every pull request checks. The start screen carries only what it shows: a workspace's conversation and header are their own chunks, which the frame loads right after the first paint, so opening a workspace never waits for them. The header moved out when sub-conversations put the start screen 767 bytes over its budget (2026-11-29). An agent's profile is a chunk of its own the same way (2026-12-03), and so is the full-size image viewer, after images in a message put the start screen 273 bytes over (123,153 gzip bytes, 2026-12-14). Like the Markdown renderer, the viewer's chunk loads right after the interface starts and renders at once when a person opens an image; `check-image-viewer.mjs` fails when an opened image waits past the next frame for a chunk that has loaded. The start screen then had 405 bytes left, and 159 bytes at `0af1e89b2`: the next change that crosses the budget moves another view out the same way instead of raising it. The generated `motion` module carries only the easing script reads, the fade easing, after a sidebar fix left the start screen 38 bytes over (2026-11-30); the other curves stay in the stylesheet.
- What only some launches use loads on first use, so the start screen keeps room under its budget. The first-run welcome, the kept-changes notice, and the hire menu with its roles' summaries are chunks of their own with their own catalogs, which the frame loads right after the first paint; the start screen shows nothing until the welcome's chunk has loaded or failed, as it does until the lists arrive. They load through `viewChunk` like the other views, so a chunk that could not load shows `view_unavailable` with Restart where its view would be, and the hire menu closes and names the failure under the plus (`start-chunks.test.ts`). The canvas drawing behind the image port loads the first time an image is prepared; a load that fails rejects with `image_drawing_unavailable`, which the composer names, and is tried again on the next call. Choosing or clearing an agent's image moved into the profile's chunk, apart from the reading of listed agents' images that runs from launch. Main at `5dc339738` built its start screen at 122,775 gzip bytes; this change merged onto main at `4225c6c54` builds it at 120,685, 2,195 bytes under its budget, with 94 messages left in the start catalog (each built on the owner's Mac, 2026-12-19). A dynamic import of a module that a feature's index also exports statically moves nothing, so a lazy path goes around the index.
- Everything the start screen loads is one chunk with one stylesheet. `vite.config.ts` groups every module that the entry reaches through static imports, which Rolldown tags `$initial`. Without the group, Rolldown put each module that the start screen shares with a lazily loaded view into a small chunk of its own. The page preloaded those chunks one by one, and gzip compressed each one apart. The group took the start screen from 120,141 to 117,132 gzip bytes (2026-12-03).
- Messages load the same way. `scripts/build-catalog.mjs` compiles the one source catalog into a start catalog and one catalog for each lazily loaded view. The start catalog holds every message that a module in the start screen's bundle names. A view's catalog holds what its own modules add, and the view's loader fetches it with the view's chunk through `withMessages`, which hands the view over only once its messages are in. A lazily loaded module that names a message without such a catalog fails the catalog test, as does a compiled catalog that is stale. The split took the start screen from 122,873 to 116,728 gzip bytes, with 132 of 483 messages left in the start catalog (2026-11-30).
- Each resident core process the session host starts makes the interface load its lists twice: once for its own first request, and once more when the process starts watching what the lists read, since a change in between went unseen ([core link](../../specifications/execution/product-surfaces/ade-core-link.md), "List changes"). A list load reads the launch records and one worktree listing per project.
- Each new dependency states why it is needed and what it costs in size. Fonts ship subset to the scripts the catalogs need.

## Conversations grow without bound

A conversation can grow without limit. No layer may hold or render all of it.

- **Canonical source.** The provider's own transcript stays the canonical conversation. The session host keeps a conversation index of append-only segments with a fixed item count, each with an offset table. The index is a rebuildable projection (invariant 4), and deleting it loses nothing, except for items carried from an earlier session, whose only copy it holds ([ADR-0917](../../decisions/execution/providers/resource-limits/0917-bound-the-disk-that-carried-conversation-indexes-take.md)).
- **Bounded memory.** The session host keeps the open segment and a bounded segment cache in memory. The UI keeps a bounded window around the viewport and requests older or newer ranges by item sequence number.
- **Virtualized rendering.** The conversation list renders only visible items and a small overscan. Item heights are measured once and cached by item and width.
- **Immutable history.** A completed message never renders again. Only the streaming tail updates.
- **Frame-bound streaming.** Streamed deltas are coalesced to at most one UI update per animation frame, for the lead and for the joined agents together. Until pli_78ffdf73 each joined agent's delta was an update of its own. With a lead and three agents writing at once over 599 items each at four times the usual rate, in a headless WebKit page on 2026-12-24, the median of five runs went from 222 frames over 25 ms to 2 and from a peak of 320 MB (295 to 350) to 220 MB (198 to 308), so the peak ranges overlap; memory after a forced collection stayed at 97 and 94 MB. The installed app was not measured.
- **Deferred heavy content.** Large tool output starts collapsed and loads on demand. Markdown is parsed only for visible items and block by block: a block whose text is final is parsed and rendered once, so a complete item parses once, and the streaming one parses only its last block each frame and then once more, whole, when it finishes. S1.6c measured the parser below a frame's budget even for a 163 KB message (4.5 ms), so it runs on the main thread; syntax highlighting, when it arrives, is measured the same way before it may join it. The Markdown renderer is its own chunk, loaded right after the interface starts.

## Measurement

A performance harness runs fixed scenarios on the owner's Mac and in WSL:

- idle with the window visible, with and without a focused text field, and idle with the window hidden;
- twenty idle workspaces;
- a conversation with 100,000 items, opened and scrolled;
- streaming at the provider's fastest rate;
- a soak run of repeated workspace opening and closing;
- a conversation with 100,000 items that messages keep arriving in, for its memory (`busy-conversation`).

It records CPU, resident memory, JavaScript heap, frame times, long tasks, input latency, and disk writes. The interface's scenarios run in the release shell's webview through `apps/ade/scripts/measure-webview.mjs`, which the S1.6b section of the ADE roadmap describes. Its `long-conversation-light` and `long-conversation-dark` scenarios open the 100,000-item conversation and count each miss of the layout: the header off the window's top, the log outside the window or not scrolling, or the reply card outside the window or not taking typing. The budget is zero misses. The `busy-conversation` scenario sends a message each 500 ms for 45 seconds into the same conversation while the runner reads the web process's footprint, which counts the graphics memory that its resident size leaves out. The growth counts from 12 seconds in, once opening has filled the caches; with too few samples it is unknown (pli_6e4f7888). The run counts only when the newest row that shows something (`apps/ade/src/platform/measure/busy.ts`) names the last message sent; otherwise it stops as `measure_message_not_shown`. The mark a turn ends with is a row that draws nothing, and while the scenario read that row it stopped as `measure_wait_timeout`, yet a verdict was still made from the samples read until then. A scenario that stops with an error, whichever it is, now has no verdict: its value and whether it stayed within are unknown (`apps/ade/scripts/measure-verdicts.mjs`). On 2026-12-24, in the release shell on the owner's Mac, five runs of the current app grew by -7 to 16 MB, with every sample after the warm-up between 140 and 176 MB, and three runs of ADE 0.27.12 without the fix of pli_6e4f7888 grew by 1,624 to 1,632 MB, so the budget stays at 50 MB. The current app with that fix alone taken back grew by -7 to 0 MB in three runs, so later changes to the list hold the memory down too, and this scenario would not notice the loss of that one rule (pli_f6818afb). No scenario runs the soak of repeated opening and closing yet, so its budget is unmeasured; on every pull request the main area check counts instead what a view that left still keeps in memory ([ADE motion](../../specifications/execution/product-surfaces/ade-motion.md), "Coming and going"; pli_2e6bc861). The reader's scroll has no measured scenario: the scenarios that counted moved rows and the list's own writes were removed with the list whose corrections they drove, and the owner judges the list on the installed preview (pli_ef44d94c). The `chunk-restart-light` and `chunk-restart-dark` scenarios run in a window that `apps/ade/scripts/measure-restart.mjs` starts through LaunchServices from a build without the conversation's chunk: the window reports the failure line where the conversation opens, the harness moves a complete build over the running program, as an install replaces a bundle, and the window presses Restart; the relaunched window runs the scenario again and reports the conversation it shows. The `open-failure-light` and `open-failure-dark` scenarios open the seeded conversation and wait for the card that says what Lervo could not do: the runner serves the scripted core `without-provider`, so resuming the seeded session fails over the rows its index saved, or serves it with its provider and, once the scenario reports the rows shown, serves one `without-provider` in its place, so the reconnect fails over those rows. Each reports the card's text and the rows shown before and after it. `apps/ade/scripts/measure-streaming.mjs` compares two builds of the conversation's own streaming work in a headless WebKit, without the shell or the session host, so it runs while the Mac is in use. WebKit reports no JavaScript heap or long tasks, so the harness reports resident memory and frames over 50 ms instead. Cheap checks, such as bundle and binary size, run on every pull request. The full harness runs before each release, so continuous integration stays inexpensive.

A measured window opens behind the app a person is using. It shows without taking focus, at launch or when its page is ready, so a run never pulls the person's typing into it (pli_be273a55), and it never raises itself over the person's window. WebKit stops the frames of a window that others cover, so on a screen that app filled a run measured nothing, and the install of ADE 0.27.14 waited for a free screen (pli_38cafb8e). The shell therefore turns WebKit's occlusion detection off for a measured window alone (`draw_while_covered` in `apps/ade/src-tauri/src/measure.rs`, through the crate `apps/ade/webview-occlusion`): it draws at the display's rate behind a window that fills the screen and in a Space that is not in front. The user's own window keeps WebKit's rule, which spares the Mac the frames nobody sees.

A window that is not on screen at all still counts as hidden and draws nothing. The scenarios count their waits in frames, so one whose window stays hidden for 2 seconds stops and reports `measure_window_hidden` with the time it stopped (`apps/ade/src/platform/measure/hidden.ts`, pli_f16e819f). That is an app that does not show its window, or a WebKit that did not take the setting; the shell names the second as `measure_covered_drawing_unset` on its error stream. `idle-hidden`, which hides its own window, is the one exception. `check:real-app` prints the error of each scenario that did not measure, and none of them passes (pli_81946501). A report over 1 MiB is refused: the shell writes `measure_report_too_large` with the report's size and the limit to the file the runner waits for, so the run stops with that reason instead of at its time limit (pli_e369363f). Whether a window draws while the display sleeps or is locked is not measured.

## Budgets

These are the ADE's budgets, including S1's initial targets. Until S1 records a measured baseline, they are targets.

| Measure                                                               | Target                             |
| --------------------------------------------------------------------- | ---------------------------------- |
| Cold start to the start screen                                        | 500 ms                             |
| Keystroke to echo, p95                                                | The next frame (25 ms at most)     |
| UI idle memory                                                        | 150 MB                             |
| Session host idle memory                                              | 30 MB                              |
| Installed size, excluding provider CLIs                               | 20 MB                              |
| Interface JavaScript that the start screen loads, gzip                | 120 KB                             |
| Any interface chunk that loads on first use, gzip                     | 160 KB                             |
| UI CPU, idle with the window visible and no text field focused        | under 0.5% of one core             |
| UI CPU, idle with the window hidden                                   | under 0.1% of one core             |
| Session host CPU with twenty idle sessions                            | under 0.2% of one core             |
| Session host memory per idle session                                  | at most 5 MB                       |
| First paint after opening a workspace with 100,000 conversation items | 100 ms                             |
| Scrolling that conversation                                           | 60 fps; no task longer than 50 ms  |
| UI memory with that conversation open                                 | at most 50 MB above idle           |
| Memory grown while rows arrive in it for 45 seconds                   | at most 50 MB                      |
| Streamed delta to the page, p95                                       | 33 ms                              |
| Streamed delta to screen, p95                                         | 33 ms plus `motion.duration.pace`  |
| Memory after the soak run                                             | within 5% of the starting baseline |

The launch view counts toward the cold-start budget. It waits for the first lists so the start screen does not fill in after it appears, but it leaves no later than 500 ms after the window's navigation start, whether the lists have loaded or not.

### Revisions after the first baseline

On 2026-11-24 the S1.6b harness showed that three targets measured something besides the interface's own work, so they were revised. The S1.6b section of the [ADE roadmap](../../roadmap/ade.md) holds the measurements. The owner's Mac was busy with other work during those runs, so their CPU and latency figures may read high.

- **Idle CPU with the window visible.** The start screen opens with its input card focused, by design, and a focused field redraws each time its caret blinks.
  - The start screen measured 1.53–1.83% of one core with the focus and 0.03% without it.
  - One focused text field alone in the same window measured 1.57%.
  - A transparent caret, and removing the input card's `backdrop-filter`, left the cost unchanged.

  The target now applies with no field focused. With the input card focused, the ADE must run no animation and change no DOM. The native window material adds nothing: on 2026-11-25 the lone focused field measured 1.53% in the window with its material and 1.57% in an opaque window, about 0.5% each in the shell, the GPU process, and the web content process. That is WebKit's own cost of a blinking caret, and this WebKit has no `caret-animation` to stop the blink. The caret blinks only while the window is in front with the field focused. Dropping the focus when idle and restoring it on the first keystroke was rejected: it hides the caret that invites typing, and it risks losing the first jamo of Korean input.

- **Streamed delta to screen.** The [motion specification](../../specifications/execution/product-surfaces/ade-motion.md) lets streamed text trail its arrival by up to `motion.duration.pace` (120 ms). The 33 ms target now applies to the page, and the screen's target adds the pace: 153 ms. The harness also checks each delta's trail against the pace plus one frame.
- **Keystroke to echo.** The harness types each key right after a frame, so whenever the interface's work fits in a frame it reads one frame interval, 16.7 ms at 60 Hz, and a 16 ms target could never pass. The target is now the next frame. The harness counts an echo of 25 ms or less, one and a half intervals, as the next frame, because a missed frame reads two.
  - That check misses a slowdown that still fits in a frame, so the harness also reports the interface's work per keystroke.
  - Keystrokes come from the page, so IME composition, such as Korean input, is not measured.
