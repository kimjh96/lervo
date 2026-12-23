import { observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

type List = Virtualizer<HTMLDivElement, Element>;

/** How many frames a write can take to reach the thread that scrolls. */
const FRAMES_TO_ARRIVE = 2;

/**
 * How the list writes its scroll and reads it back, as two of the virtualizer's options.
 *
 * The app's WebKit scrolls on a thread of its own, so the page and that thread each know something
 * the other does not yet, and both show when the wheel turns as the list writes (pli_3376eb5c).
 *
 * - The wheel can have moved the element further than the page knows. A place written then undoes
 *   that part of the wheel, and a distance is added to it, so the list writes distances. In a real
 *   window, 19,200 px of wheel with 63 writes lost 752 to 848 px written as places and nothing
 *   written as distances.
 * - The thread can not have the write yet. Its next word is then the old place moved by the wheel,
 *   and a frame later the new one. Taken as it was, the list unmounted the rows being read for
 *   those of the old place, and the view stayed without rows for about 80 ms. So a place told from
 *   before the write is read with the distance still to come.
 *
 * Only a write farther than the view is read so: the rows of a nearer one are mounted either way,
 * and a wheel can come as far by itself.
 */
export function distanceScroll(): Pick<List["options"], "scrollToFn" | "observeElementOffset"> {
  let written: { from: number; distance: number } | null = null;
  /** Where the element stands once it has what was written to it. */
  const placeOf = (told: number) => {
    if (written === null) return told;
    const arrived = Math.abs(told - written.from) > Math.abs(written.distance) / 2;
    return arrived ? told : told + written.distance;
  };
  return {
    scrollToFn: (offset, { adjustments = 0, behavior = "auto" }, { scrollElement }) => {
      if (scrollElement === null) return;
      const from = scrollElement.scrollTop;
      const distance = offset + adjustments - placeOf(from);
      scrollElement.scrollBy({ top: distance, behavior });
      if (behavior === "smooth" || Math.abs(distance) <= scrollElement.clientHeight) return;
      const write = { from, distance };
      written = write;
      afterFrames(FRAMES_TO_ARRIVE, () => {
        if (written === write) written = null;
      });
    },
    observeElementOffset: (list, told) =>
      observeElementOffset(list, (offset, isScrolling) => told(placeOf(offset), isScrolling)),
  };
}

/** Runs `then` in the frame that many frames from now, after that frame's scroll events. */
function afterFrames(frames: number, then: () => void): void {
  requestAnimationFrame(() => (frames > 1 ? afterFrames(frames - 1, then) : then()));
}
