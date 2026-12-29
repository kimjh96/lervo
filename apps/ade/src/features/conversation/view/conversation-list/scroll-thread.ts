/**
 * What the page can know of the thread that scrolls. The app's WebKit scrolls on a thread of its
 * own, so for a moment after a write that thread can still tell the place from before it.
 */

/**
 * Whether the page is zoomed (`⌘+`, `⌘−`). WebKit counts the zoom in `devicePixelRatio` and leaves it
 * out of `resolution`, so the two differ only then, whatever the display's own scale is.
 *
 * The thread that scrolls takes a distance in the display's points, and WebKit hands it the page's
 * pixels as they are (`Element::scrollBy`, macOS 26.5). In a window zoomed to 1.2 the view then stood
 * a sixth of the way short of where the page had it, over rows that were not mounted, and an opened
 * conversation was blank (pli_161437bb). A place it does convert.
 */
export const isZoomed = (view: Pick<Window, "devicePixelRatio" | "matchMedia">): boolean =>
  !view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`).matches;

/** How many frames a write can take to reach the thread that scrolls. */
export const FRAMES_TO_ARRIVE = 2;

/**
 * How long a place the list moved the view from can still be told, since the view left it or a
 * scroll last told it: the frames a write takes to arrive, and as many again until the thread's next
 * word. The page reads the old place until that word: four frames in a real window on a busy Mac.
 * A key's scroll is waited for as long (`keyScroll`).
 */
export const FRAMES_TOLD = 2 * FRAMES_TO_ARRIVE;

/** The element rests on whole pixels, so once it has a write it stands nearer than this to its end. */
export const REST_PX = 1;

/** Runs `then` in the frame that many frames from now, after that frame's scroll events. */
export function afterFrames(frames: number, then: () => void): void {
  requestAnimationFrame(() => (frames > 1 ? afterFrames(frames - 1, then) : then()));
}
