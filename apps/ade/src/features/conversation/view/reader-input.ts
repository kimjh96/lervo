/**
 * How long after a wheel, key, or drag a scroll counts as the reader's. Every listener counts it
 * from the input's own time (`Event.timeStamp`, on the `performance.now()` clock), so each that
 * asks whether the reader still scrolls gets one answer: what the list releases at their rest is
 * what the view keeps at their rest (pli_39f42f88). The time passes only in a frame that began
 * after it: the browser reports a scroll in the next frame it renders, so a page busy past the
 * time has not yet heard where the reader's last input moved them.
 */
const USER_SCROLL_MS = 300;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** The reader's own scroll input on a list, which tells their scrolls from the view's own. */
export interface ReaderInput {
  /**
   * Whether the reader scrolls the list now: they hold the scroll bar, or turned it a moment ago
   * and no frame has rendered since that moment passed.
   */
  recent: () => boolean;
  /** Whether the reader holds a press on the list, as on its scroll bar, which moves it with no input. */
  pressed: () => boolean;
  stop: () => void;
}

/**
 * Listens for the reader's own scroll input on `element`: a wheel, including a trackpad's momentum,
 * a scroll key, or a press that may drag the scroll bar. Scrolls the view makes itself, such as
 * following new text or keeping the reader's place, come with none of these. `onInput` hears each
 * input as it comes, before the scroll it moves.
 */
export function readerInput(element: HTMLElement, onInput?: () => void): ReaderInput {
  let dragging = false;
  let at = Number.NEGATIVE_INFINITY;
  // When the last frame the browser rendered since the reader's input began. Read from the clock
  // alone, a rest timer that a busy page ran 450 ms late found the input's time passed and let go
  // of what the list held before the frame that reported the reader's scroll: the list wrote its
  // scroll into a step the browser had not reported (Linux CI and a blocked headless page, 2 of 2,
  // 2026-12-15; pli_39f42f88).
  let framed = Number.NEGATIVE_INFINITY;
  let frame: number | undefined;
  const watch = (time: number) => {
    framed = time;
    frame = time < at + USER_SCROLL_MS ? requestAnimationFrame(watch) : undefined;
  };
  const input = (event: Event) => {
    at = event.timeStamp;
    frame ??= requestAnimationFrame(watch);
    onInput?.();
  };
  const key = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key)) input(event);
  };
  const press = (event: PointerEvent) => {
    dragging = true;
    input(event);
  };
  const release = () => (dragging = false);
  element.addEventListener("wheel", input, { passive: true });
  element.addEventListener("keydown", key);
  element.addEventListener("pointerdown", press);
  globalThis.addEventListener("pointerup", release);
  return {
    recent: () => dragging || framed < at + USER_SCROLL_MS,
    pressed: () => dragging,
    stop: () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      element.removeEventListener("wheel", input);
      element.removeEventListener("keydown", key);
      element.removeEventListener("pointerdown", press);
      globalThis.removeEventListener("pointerup", release);
    },
  };
}
