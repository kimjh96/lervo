import { motion } from "@lervo/design-tokens";

import { readerInput } from "./reader-input";

/** What the list hears, and when. */
interface Heard {
  /** The reader's own input, as it comes, before the scroll it moves. */
  readonly input: () => void;
  /** A row that grew or shrank on its own, with no commit of the list. */
  readonly changed: () => void;
  /** The reader's rest: no input of theirs for the rest time since their last input or scroll. */
  readonly rested: () => void;
  /** A scroll of the list, the reader's or the view's own. */
  readonly scrolled: () => void;
}

/**
 * Hears what changes the list with no commit of its own: a row that grows or shrinks on its own,
 * as when its summary arrives, and the reader's input and scroll, and their rest. Returns whether
 * the reader scrolls now and what stops hearing them.
 *
 * A rest is counted from the reader's input as well as from the scroll: a reader who presses the
 * wheel against the list's end moves no scroll, yet still scrolls, and what waits for their rest
 * waits until they let go.
 *
 * The room is the list's padding, outside the content box watched here: set inside that box, it
 * changed the box again in the same delivery, which the browser reported as a ResizeObserver loop
 * (2026-12-14; pli_39f42f88).
 */
export function hearList(
  element: HTMLElement,
  list: Element,
  on: Heard,
): { recent: () => boolean; stop: () => void } {
  let rest: ReturnType<typeof setTimeout> | undefined;
  function rested() {
    if (reader.recent()) rest = setTimeout(rested, motion.scrollRestMs);
    else on.rested();
  }
  function awaitRest() {
    clearTimeout(rest);
    rest = setTimeout(rested, motion.scrollRestMs);
  }
  const reader = readerInput(element, () => {
    on.input();
    awaitRest();
  });
  const observer = new ResizeObserver(on.changed);
  observer.observe(list);
  const scrolled = () => {
    on.scrolled();
    awaitRest();
  };
  element.addEventListener("scroll", scrolled, { passive: true });
  return {
    recent: reader.recent,
    stop: () => {
      clearTimeout(rest);
      reader.stop();
      observer.disconnect();
      element.removeEventListener("scroll", scrolled);
    },
  };
}
