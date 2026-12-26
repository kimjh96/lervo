/**
 * What the page can know of the thread that scrolls. The app's WebKit scrolls on a thread of its
 * own, so for a moment after a write that thread can still tell the place from before it.
 */

/** How many frames a write can take to reach the thread that scrolls. */
export const FRAMES_TO_ARRIVE = 2;

/** The element rests on whole pixels, so once it has a write it stands nearer than this to its end. */
export const REST_PX = 1;

/** Runs `then` in the frame that many frames from now, after that frame's scroll events. */
export function afterFrames(frames: number, then: () => void): void {
  requestAnimationFrame(() => (frames > 1 ? afterFrames(frames - 1, then) : then()));
}
