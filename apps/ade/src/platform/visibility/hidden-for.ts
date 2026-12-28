import type { VisibilityPage } from "./visible";

/**
 * Calls `hidden` once when the window has stayed hidden, minimized, or covered for `forMs` on end,
 * counting from now if it already is. A window that shows again before then starts the count over.
 * WebKit stops a covered window's frames, so a caller that waits on frames learns why they stopped.
 * Returns the stop function.
 */
export function onceHiddenFor(
  hidden: () => void,
  forMs: number,
  page: VisibilityPage = document,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", count);
  };
  function count() {
    clearTimeout(timer);
    timer =
      page.visibilityState === "hidden"
        ? setTimeout(() => {
            stop();
            hidden();
          }, forMs)
        : undefined;
  }
  count();
  page.addEventListener("visibilitychange", count);
  return stop;
}
