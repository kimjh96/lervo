import { observeElementOffset, type Virtualizer } from "@tanstack/react-virtual";

import type { EndRest } from "./end-rest";
import { afterFrames, FRAMES_TO_ARRIVE, isZoomed, REST_PX } from "./scroll-thread";

type List = Virtualizer<HTMLDivElement, Element>;

/** A write farther than the view: where it began, and how far it and the nearer ones since went. */
interface Write {
  readonly from: number;
  distance: number;
}

/**
 * How the list writes its scroll and reads it back, as two of the virtualizer's options.
 *
 * The app's WebKit scrolls on a thread of its own, so the page and that thread each know something
 * the other does not yet, and both show when the wheel turns as the list writes (pli_3376eb5c).
 *
 * - The wheel can have moved the element further than the page knows. A place written then undoes
 *   that part of the wheel, and a distance is added to it, so the list writes distances. In a real
 *   window, 19,200 px of wheel with 63 writes lost 752 to 848 px written as places and nothing
 *   written as distances. A distance goes wrong in a zoomed window (`isZoomed`) and before the
 *   thread has the element (`useKnownToThread`), so both are written places. A zoomed window loses
 *   that part of the wheel; no wheel has turned over an element the thread does not have.
 * - The thread can not have the write yet. Its next word is then the old place moved by the wheel,
 *   and a frame later the new one. Taken as it was, the list unmounted the rows being read for
 *   those of the old place, and the view stayed without rows for about 80 ms. So a place told from
 *   before the write is read with the distance still to come.
 *
 * The element stands nowhere past its ends, so both places are taken inside them. A jump from the top
 * of a window read back 1,200 items lets go of half of them, and the browser holds the view at the
 * new end, less than half of what was written. Taken for the place from before, that got the
 * distance a second time, and the next write sent the view back to the top.
 *
 * A view that grows at the end does the same with nothing written: the browser holds it at the new
 * end, and the page still tells the old place, past it. A distance is counted from inside the ends
 * then too. Counted from the place told, it took off once more what the browser had: 127 px up as a
 * reader wheeled up from the end of a window just widened (pli_6fff4077). The list is still told the
 * place past the end, since the virtualizer holds its writes there. So the place it keeps is past the
 * end by as much until it is told another, and a write of that place comes out as much too far down
 * unless it is taken off (pli_5924fcb1). A second write before that is counted from where the first
 * one ends, as the place told is still the old one.
 *
 * Only what the page told past the end is taken off. The list also keeps a place past the end when a
 * row above grew and the element is not yet as tall. That part is the reader's: cut off at the end, a
 * row measured next left the view 15 px above it.
 *
 * A place that is where the last write ends has that write, whatever the places before it are. The
 * element rests on whole pixels, so a write to a part of a pixel is told a little off, and in a list
 * that became shorter the place from before counts as the end too, which is then nearer by that part.
 * Taken for that place, it got the distance twice, and the rows went down and up (pli_8a5ecaca).
 *
 * A write goes no farther than the end as it is when it is made, so only that part is still to come.
 * The virtualizer can write in the commit before the list is as long as it wrote for, and write
 * again once it is. With the part cut off counted as still to come, that second write came out as
 * 0 px: a reader back at the live end of a growing reply stood a page above it (pli_47d28d90).
 *
 * A second write can come before the thread has the first, as when a message is sent just after a
 * page landed. A place is then read with the distance of each write it does not have yet.
 *
 * A reader whose wheel takes them back to where a write started stands at the same place as one
 * whose thread does not have it. Only time tells them apart, so a place read with a distance still
 * to come is read again as it is, one frame after the write's last, unless a scroll told a new one
 * by then. Without that, a short part of a page landed above a reader wheeling at the top, and the
 * list stood at the place written while the view stood at the top (pli_e6211574).
 *
 * In that one frame the list still keeps the place with the distance in it, so what it writes is
 * counted with the distance too, until a place is told. Counted without it, a commit in that frame
 * wrote the whole distance again and sent a reader at the top back down (pli_bcf2bb85).
 *
 * Until then neither can be told from the other, so `onDoubt` is given the place told as well, and the
 * rows there are mounted beside those of the place read. A page that landed whole above a reader who
 * wheeled on past it left the view without rows for two frames (pli_10ab89d2). It is given null once
 * the place told is taken as it is.
 *
 * Only a write farther than the view is read so: the rows of a nearer one are mounted either way,
 * and a wheel can come as far by itself. A nearer one still moves the end of the far one before it.
 * Left out, the rows measured after a far write moved the view away from the end kept for it, until
 * it stood nearer to where that write began. It was then read as standing at the far end, 439 px from
 * where it was: a correction of 29 px went out as 468, and the write back to the live end as none,
 * which ended the following with nobody scrolling (pli_dc29302e).
 *
 * A correction goes to a whole pixel, and the list lies by the part it leaves (`endRest`).
 */
export function distanceScroll(
  onDoubt: (told: number | null, isScrolling: boolean) => void,
  isKnownToThread: () => boolean,
  rested: Pick<EndRest, "keeps" | "pixelFor">,
): Pick<List["options"], "scrollToFn" | "observeElementOffset"> {
  /** The writes the thread may not have yet, oldest first, each from where those before it end. */
  let writes: readonly Write[] = [];
  /** Those of the writes the thread has by now, though the list's place was told before that. */
  const arrived = new WeakSet<object>();
  /** Until the next place is told: how far past the end the last one was, and where the element is. */
  let pastEnd: { by: number; stands: number } | null = null;
  /** Tells the element's place again, while the last one told had a distance still to come. */
  let tellAgain: (() => void) | null = null;
  /** The place told that may be where the element stands, though the list reads another. */
  let doubted: number | null = null;
  const doubt = (place: number | null, isScrolling: boolean) => {
    if (place === doubted) return;
    doubted = place;
    onDoubt(place, isScrolling);
  };
  /** Where the element stands once it has what was written to it. */
  const placeOf = (told: number, element: HTMLElement) => {
    const inside = (place: number) => insideEnds(place, element);
    const last = writes.at(-1);
    if (last === undefined) return told;
    let nearest = Math.abs(told - inside(last.from + last.distance));
    if (nearest < REST_PX) return told;
    let place = told;
    let toCome = 0;
    for (const { from, distance } of writes.toReversed()) {
      toCome += distance;
      const away = Math.abs(told - inside(from));
      if (away >= nearest) continue;
      nearest = away;
      place = inside(told + toCome);
    }
    return place;
  };
  return {
    scrollToFn: (
      offset,
      { adjustments = 0, behavior = "auto" },
      { scrollElement, scrollOffset, targetWindow },
    ) => {
      if (scrollElement === null || targetWindow === null) return;
      const inside = (place: number) => insideEnds(place, scrollElement);
      const told = scrollElement.scrollTop;
      const stands = inside(pastEnd?.stands ?? placeOf(told, scrollElement));
      if (told > inside(told)) pastEnd ??= { by: told - inside(told), stands };
      // Any place but the one the list keeps is one it goes to, counted from the element's own end.
      const corrects = offset === scrollOffset;
      const place = offset - (corrects ? (pastEnd?.by ?? 0) : 0) + adjustments;
      const distance = (corrects ? rested.pixelFor(place) : place) - stands;
      if (isZoomed(targetWindow) || !isKnownToThread())
        scrollElement.scrollTo({ top: stands + distance, behavior });
      else scrollElement.scrollBy({ top: distance, behavior });
      const ends = inside(stands + distance);
      if (pastEnd !== null) pastEnd = { ...pastEnd, stands: ends };
      const moves = ends - stands;
      if (behavior === "smooth") return;
      if (Math.abs(moves) <= scrollElement.clientHeight) {
        const last = writes.at(-1);
        if (last !== undefined)
          last.distance = inside(last.from + last.distance) + moves - last.from;
        return;
      }
      const write: Write = { from: stands, distance: moves };
      writes = [...writes, write];
      afterFrames(FRAMES_TO_ARRIVE, () => {
        arrived.add(write);
        afterFrames(1, () => {
          writes = writes.filter((each) => each !== write);
          tellAgain?.();
        });
      });
    },
    observeElementOffset: (list, told) => {
      const tell = (offset: number, isScrolling: boolean) => {
        const element = list.scrollElement;
        writes = writes.filter((each) => !arrived.has(each));
        const place = element === null ? offset : placeOf(offset, element);
        tellAgain =
          element === null || place === offset
            ? null
            : () => tell(element.scrollTop, list.isScrolling);
        pastEnd = null;
        told(place, isScrolling);
        rested.keeps(list.scrollOffset ?? place);
        // After the list has the place read, whose rows then stay as those told come and go.
        doubt(place === offset ? null : offset, isScrolling);
      };
      const stop = observeElementOffset(list, tell);
      return () => {
        tellAgain = null;
        pastEnd = null;
        doubt(null, false);
        stop?.();
      };
    },
  };
}

/** The place nearest to `place` that the element can stand at. */
function insideEnds(place: number, element: HTMLElement): number {
  return Math.max(0, Math.min(place, element.scrollHeight - element.clientHeight));
}
