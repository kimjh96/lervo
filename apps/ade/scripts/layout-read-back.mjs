// Brings the earlier-page harness to a window that ends before the live end, for scenes that read
// later pages or jump from there.

/* global document, requestAnimationFrame, WheelEvent -- handed to the page */

/**
 * Reads up to the conversation's start, a frame at a time, until the window holds it, then
 * reconnects having missed more than a page at the live end, so the window ends before the live
 * end: the window keeps every page the reader read back, and only a reconnect leaves later pages to
 * read. Each frame's move goes after a wheel event, as a real wheel's does.
 */
export const readBackAndReconnect = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    for (let frame = 0; frame < 600 && !globalThis.__layout.earlierHoldsStart(); frame += 1) {
      const by = log.scrollTop + log.scrollHeight - log.clientHeight;
      log.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
      log.scrollTop -= by;
      await new Promise((painted) => requestAnimationFrame(painted));
    }
    if (!globalThis.__layout.earlierHoldsStart()) return false;
    globalThis.__layout.earlierReconnect();
    return !globalThis.__layout.earlierHoldsLiveEnd();
  });
