import { afterFrames, FRAMES_TO_ARRIVE } from "./scroll-thread";

/** Where a block stands in its own content. */
interface Place {
  readonly left: number;
  readonly top: number;
}

/** Where a block stands until it first scrolls. */
const START: Place = { left: 0, top: 0 };

const placeOf = (block: Element): Place => ({ left: block.scrollLeft, top: block.scrollTop });

/** Whether an element whose content overflows it as `overflow` says has room to go by `delta`. */
export const hasRoom = (delta: number, overflow: string, at: number, end: number): boolean =>
  delta !== 0 &&
  (overflow === "auto" || overflow === "scroll") &&
  (delta < 0 ? at > 0 : at <= end - 1);

/** Whether a wheel scrolls `block` from any of `places`, in either direction it turns. */
function scrolls(
  { deltaX, deltaY }: WheelEvent,
  block: Element,
  places: readonly Place[],
): boolean {
  const { overflowX, overflowY } = getComputedStyle(block);
  const right = block.scrollWidth - block.clientWidth;
  const bottom = block.scrollHeight - block.clientHeight;
  return places.some(
    ({ left, top }) =>
      hasRoom(deltaX, overflowX, left, right) || hasRoom(deltaY, overflowY, top, bottom),
  );
}

/** Tells the wheels that scroll a list from those that a block inside it takes. */
export interface WheelTaker {
  /** Notes that `block`, inside the list, scrolled. */
  readonly scrolled: (block: Element) => void;
  /** Whether a wheel heard at `list` is the list's own. */
  readonly isLists: (event: WheelEvent, list: Element) => boolean;
}

/**
 * The browser gives a wheel whole, both its directions, to the first element from the pointer
 * outward that can go either way by it. So a swipe along wide code that also rises a little moves
 * the code, and the list not at all (pli_59064110).
 *
 * On macOS the page hears a wheel once the thread that scrolls has moved the block by it. Judged by
 * where the block stands then, the wheel that brought code to its edge had no room left and read as
 * the list's (pli_90a9c74c). So it is judged also by where the block's own scrolls told it stood,
 * for the frames in which a wheel from before them can still be heard.
 *
 * A trackpad's swipe can stay with the block it began on after the block has reached its end, and
 * the page is not told so. After those frames a wheel is read as the list's there.
 */
export function wheelTaker(): WheelTaker {
  /** The place each block last told, after those it left within the last frames. */
  const told = new WeakMap<Element, readonly Place[]>();
  const placesOf = (block: Element) => told.get(block) ?? [START];
  return {
    scrolled: (block) => {
      const now = placeOf(block);
      told.set(block, [...placesOf(block), now]);
      afterFrames(FRAMES_TO_ARRIVE, () => {
        const places = placesOf(block);
        told.set(block, places.slice(Math.max(0, places.indexOf(now))));
      });
    },
    isLists: (event, list) => {
      let element = event.target instanceof Element ? event.target : list;
      while (element !== list) {
        if (scrolls(event, element, [...placesOf(element), placeOf(element)])) return false;
        // A target taken out of the page has no way up to the list.
        if (element.parentElement === null) return true;
        element = element.parentElement;
      }
      return true;
    },
  };
}
