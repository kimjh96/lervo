import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

/** A row's edges as their distances from the list's end, which only a change of the list moves. */
interface Edges {
  readonly top: number;
  readonly bottom: number;
}

/**
 * The room the list keeps under its rows when what changed below the reader moved the row they
 * read: the room of `room` less what that row's top edge moved away from the list's end, and none
 * below zero. The row they read is the first row whose bottom edge stood at or below the view's
 * top (`view`) when the edges were last read (`before`), and that the list still shows (`now`);
 * edges are distances from the list's end, so a scroll moves none of them. Without such a row, as
 * after a jump, the room stays.
 */
export function keptRoom(input: {
  readonly room: number;
  readonly view: number;
  readonly before: ReadonlyMap<Element, Edges>;
  readonly now: ReadonlyMap<Element, Edges>;
}): number {
  for (const [row, was] of input.before) {
    const edges = input.now.get(row);
    if (was.bottom > input.view || edges === undefined) continue;
    return Math.max(0, input.room - (edges.top - was.top));
  }
  return input.room;
}

/**
 * The room the list keeps under its rows while its window ends before the live end, so nothing
 * that changes below the reader moves the row they read (ADE motion, "Following the stream").
 *
 * The list lays out from its end, so the browser keeps the view's distance from the end: anything
 * that grows or shrinks below the reader moves every row above it, theirs too. Below them, while
 * the window ends before the live end, the bound drops the newest page as an earlier one lands and
 * a later page brings it back. The virtualizer places its rows by that distance in the same
 * commit, so a page that leaves or lands unmounts the rows the reader read before any layout could
 * be read: the room for those pages is the height their rows had (`dropped`, `droppedRoom`), known
 * by item before the commit. Everything else below the reader changes rows the list still shows:
 * rows mount at their own height, and a row's look follows what the window holds: a turn's line
 * opens once the page after it shows the turn ended, and a notice or a repeated message gives its
 * space back once a later item ends or repeats it. Each moves the reader's row by what it changed.
 * The room under the rows takes each such change back in the layout that made it, before the frame
 * paints, so the distance from the reader's row to the end never changes, and the view writes no
 * scroll: a write made while the platform scrolls the list on its own thread lands a frame late or
 * over the reader's next step (pli_40fa7ee0).
 *
 * Held back instead, every row a later item could still change waited for that item, and an item
 * that never comes, such as the newest line that the repository has no work records, a teammate's
 * stop line, or the first message of a turn longer than a page, held every row after it and the
 * reader could read no further (Bora on #1678).
 *
 * What the reader changes there themselves is not the room's: a line they open pushes the rows
 * below it away, and a room that took that height gave it back as a jump of the same height when
 * the last later page landed and the room ended (Bora on #1678).
 *
 * `active` says whether the room keeps the reader's row: they are away from the live end, where
 * the list follows the end and keeps no room, and no line they opened or closed is still moving,
 * which the toggle keeps by its own edge. The list reads its rows' edges only then. `dropped` is the room of the pages the
 * window dropped below the reader, which the room holds before what the list measured there.
 */
export function useKeptRoom(
  scroller: RefObject<HTMLDivElement | null>,
  active: boolean,
  hasLater: boolean,
  dropped: number,
): number {
  // What the list measured below the reader, beyond the dropped pages' room.
  const [measured, setMeasured] = useState(0);
  const edges = useRef<ReadonlyMap<Element, Edges>>(new Map());
  if (!hasLater && measured !== 0) setMeasured(0);
  const room = hasLater ? Math.max(0, dropped + measured) : 0;
  // `outside` says the list changed with no commit of it, so the room lands before the frame paints.
  const keep = useEffectEvent((outside: boolean) => {
    const element = scroller.current;
    const list = element?.firstElementChild;
    if (!active || element === null || list === null || list === undefined) {
      edges.current = new Map();
      return;
    }
    const end = list.getBoundingClientRect().bottom;
    const now = new Map<Element, Edges>();
    for (const row of list.children) {
      if (!(row instanceof HTMLElement) || row.dataset.index === undefined) continue;
      const rect = row.getBoundingClientRect();
      now.set(row, { top: end - rect.top, bottom: end - rect.bottom });
    }
    const view = end - element.getBoundingClientRect().top;
    const next = hasLater ? keptRoom({ room, view, before: edges.current, now }) : 0;
    // The edges are read again once the room lands, in the layout it makes.
    if (next === room) edges.current = now;
    else if (outside) flushSync(() => setMeasured(next - dropped));
    else setMeasured(next - dropped);
  });
  useLayoutEffect(() => keep(false));
  useEffect(() => {
    const list = scroller.current?.firstElementChild;
    if (list === null || list === undefined) return;
    // A row that grows or shrinks on its own, as when it mounts or its summary arrives, changes
    // the list's height with no commit of the list.
    const observer = new ResizeObserver(() => keep(true));
    observer.observe(list);
    return () => observer.disconnect();
  }, [scroller]);
  return room;
}
