/** The part of the document the visibility binding reads and marks. */
export type VisibilityPage = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
> & { readonly documentElement: { readonly dataset: DOMStringMap } };

/**
 * Marks the document while the window is hidden, minimized, or occluded, so stylesheets pause
 * every animation then (ADE performance, "Work only for what the user sees"). WebKit reports
 * occlusion of the window through the page's visibility. Returns the unbind function.
 */
export function bindVisibility(page: VisibilityPage = document): () => void {
  const { dataset } = page.documentElement;
  const update = () => {
    if (page.visibilityState === "hidden") dataset.visibility = "hidden";
    else delete dataset.visibility;
  };
  update();
  page.addEventListener("visibilitychange", update);
  return () => {
    page.removeEventListener("visibilitychange", update);
    delete dataset.visibility;
  };
}

/**
 * Calls `check` when the window becomes visible, and every `everyMs` while it is visible, so a
 * check that polls costs nothing while nobody can see its result. WebKit reports a window that
 * another one covers as hidden. Returns the stop function.
 */
export function whileSeen(
  check: () => void,
  everyMs: number,
  page: VisibilityPage = document,
): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const pace = () => {
    clearInterval(timer);
    timer = page.visibilityState === "hidden" ? undefined : setInterval(check, everyMs);
  };
  const shown = () => {
    pace();
    if (timer !== undefined) check();
  };
  pace();
  page.addEventListener("visibilitychange", shown);
  return () => {
    clearInterval(timer);
    page.removeEventListener("visibilitychange", shown);
  };
}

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
