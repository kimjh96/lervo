import type { ConversationItem } from "@lervo/session-host-contract";
import { movesItsSpace } from "@lervo/ui";
import { useVirtualizer, type VirtualItem, type Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { HeldWords } from "../../model/held-words";
import type { ReadersPlace } from "../../model/waiting-lines";
import { distanceScroll } from "./distance-scroll";
import { useDockRoom } from "./dock-room";
import { useEndInView } from "./end-in-view";
import { judgeHeight } from "./first-height";
import { measureMounted, measureNow, useDrawnInFrame } from "./growth-in-frame";
import { useKeyScroll } from "./key-scroll";
import { type ReadersScroll, readersScroll } from "./live-end";
import { useMeasuredAbove } from "./measure-above";
import { useEdges } from "./page-edges";
import { usePageLanding, type WaitingRow } from "./page-landing";
import { estimatedRowHeight } from "./row-estimate";
import { useRowKeys } from "./row-keys";
import { type RowRooms, rowRooms } from "./row-marks";
import { firstInFlow, OVERSCAN_ROWS, type RowLies, rowLies, withRowsTold } from "./rows-to-mount";
import { startRoomOf } from "./start-room";
import { knowsItsPlace, rowsInView, useToldPlace } from "./told-place";
import type { useViewMoves } from "./view-moves";
import { useViewSize } from "./view-size";
import { rowOf } from "../../model/row-names";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface ShownWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly readBack?: boolean;
}

/** A row to mount: one of the virtualizer's, or one of a page that waits to land (`usePageLanding`). */
type ListRow = Pick<VirtualItem, "key" | "index" | "start"> | WaitingRow;

/** Shows the newest page; resolves whether the window reaches the live end. */
export type ShowLatest = () => Promise<boolean>;

/**
 * The virtualizer follows no growth at the end by itself. It takes a reader's first pixel up, right
 * after a write, for that write's rounding, and took them back down by it and the growth. Whether
 * the view stands at the end is judged in one place (`useEndInView`).
 */
const NEVER_AT_END = Number.NEGATIVE_INFINITY;

/** What the list is given: the window it shows and what lies around it. */
interface ListInput<W extends ShownWindow> {
  scroller: RefObject<HTMLDivElement | null>;
  window: W;
  /** The rows of sent replies that the session's copies stand in, by item ID, to the row's key. */
  sentRows: ReadonlyMap<string, string>;
  /** The items whose rows show nothing, now or once they are over. */
  over: ReadonlySet<string>;
  /** The words that fold under a held answer. */
  held: HeldWords;
  /** The items before which the speaker changes, whose rows name who speaks. */
  changes: ReadonlySet<string>;
  /** How tall the earlier page's failure line stands above the first row. */
  failureHeight: number;
  /** What floats over the list's end, such as the reply card. */
  dock: RefObject<HTMLElement | null>;
  /** Shows the list at once, when the view continues one already on screen. */
  continues: boolean;
  /** Whether the view around the list still arrives, so a list placed now fades with it alone. */
  arriving: boolean;
  /** Notes how far each write moves the scroll, for the record of the view's moves. */
  writes: ReturnType<typeof useViewMoves>["writes"];
  /** Notes each judgment of whether the view stands at the end, for the same record. */
  judged: ReturnType<typeof useViewMoves>["judged"];
  /** Told after each commit where the reader stands, so no line goes in between those in view. */
  stands: (place: ReadersPlace) => void;
  onLoadEarlier: () => void;
  onLoadLater: () => void;
  /**
   * Whether the reader stands at the live end, told as it changes from what the window knows
   * (`readBack`): away from it, the window drops none of the rows they read.
   */
  onLiveEnd: (live: boolean) => void;
}

/** What the view draws the list from. */
interface ListView {
  /** The items the list shows, from its window's first settled row, and how many come before. */
  shown: readonly ConversationItem[];
  behind: number;
  /** Whether the first of them is the conversation's first. */
  startsConversation: boolean;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** The rows to mount, and where each of them lies. */
  rows: readonly ListRow[];
  lies: (index: number) => RowLies;
  /**
   * Whether a row that arrives now opens its space: one that lies in the flow where the view starts or
   * below. One that lands above the view takes its space at once, and the virtualizer keeps the row
   * being read: opened there, it had the list write its scroll each frame, against a wheel too.
   */
  opens: (row: ListRow) => boolean;
  /** The marks of a row (`rowMarks`), the same while they stay. */
  marks: RowRooms["marks"];
  /** Measures a row of the list, one that has just `arrived` in its commit, and one of a page that waits to land. */
  measure: (node: HTMLDivElement | null, arrived: boolean) => void;
  measureWaiting: (node: HTMLElement | null) => void;
  /** Whether the view stands at the conversation's live end. */
  live: boolean;
  placed: "now" | "arrive" | null;
  /** Goes to the end, once `showLatest` shows the newest page where the window ends before it. */
  follow: (showLatest: ShowLatest) => void;
  /** Brings the row of an item to the view's middle, if the list has it. */
  showItem: (itemId: string) => void;
}

/**
 * The conversation's virtualized list, in reading order from the top. The virtualizer's own chat
 * settings keep the reader's place, and the list adds no correction to them: `anchorTo: "end"`
 * keeps the row being read while earlier pages land and rows above it are measured. The live end
 * the list follows itself (`useEndInView`): the virtualizer's `followOnAppend` knows only a new last
 * row, and a room also gains rows before its last (`roomView`) and changes the last one in place
 * (pli_108b245e).
 *
 * It does not lay out from its end (`column-reverse`): the WebKit the app runs on paints such a
 * scroller one frame off by the change of its height when that changes during a scroll, and a
 * virtual list's height changes each time a row is first measured (conversation-scroll.md).
 *
 * The room above the first row, where the earlier page's failure line stands, is the list's own start
 * padding (`startRoomOf`), given in the render that lands the rows. The room under the newest row, which `dock` covers, is the list's own end padding (`useDockRoom`).
 * Held by the newest row, it passed from row to row as each arrived: both rows counted it for a
 * frame, so the view went that far past the end and came back (pli_7a1de43e).
 */
export function useConversationList<W extends ShownWindow>(input: ListInput<W>): ListView {
  const { scroller, window } = input;
  const [atEnd, setAtEnd] = useState(true);
  const live = atEnd && !window.hasLater;
  const { width, height } = useViewSize(scroller);
  const { items } = window;
  const { over, held, changes, judged } = input;
  const rooms = useMemo(() => rowRooms(items, over, changes, width), [items, over, changes, width]);
  const landing = usePageLanding(window, live, height, over, held, rooms.shows);
  const { behind, shown } = landing;
  const startsConversation = !window.hasEarlier && behind === 0;
  const count = shown.length;
  const getItemKey = useRowKeys(shown, startsConversation, input.sentRows);
  const endRoom = useDockRoom(input.dock, live);
  const [reader] = useState(readersScroll);
  const [toldPlace, doubt] = useToldPlace();
  const [scroll] = useState(() => {
    const options = distanceScroll(doubt);
    return { ...options, scrollToFn: reader.writes(input.writes(options.scrollToFn)) };
  });
  const drawing = useDrawnInFrame(live);
  const above = useMeasuredAbove(
    live,
    count,
    getItemKey,
    (index) => rooms.shows(index + behind),
    (index, overWords) => measureNow(virtualizer, index, overWords),
    (index) => landing.landed(index + behind),
    () => keyed.runs(),
  );
  // The interface does not use the React Compiler, so the virtualizer's unmemoizable functions
  // need no compiler support.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count,
    rangeExtractor: (range): number[] =>
      withRowsTold(above.rangeExtractor(range), rowsInView(virtualizer, toldPlace)),
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const item = shown[index];
      if (item === undefined) return 0;
      return landing.heightOf(rowOf(item)) ?? estimatedRowHeight(item, over, held);
    },
    getItemKey,
    overscan: OVERSCAN_ROWS,
    paddingStart: startRoomOf(startsConversation, input.failureHeight),
    paddingEnd: endRoom,
    anchorTo: "end",
    scrollEndThreshold: NEVER_AT_END,
    ...scroll,
    ...drawing.options,
    measureElement: (element, entry, list) => {
      judgeHeight(list, element);
      const index = list.indexFromElement(element);
      above.measured(index, movesItsSpace(element));
      const item = shown[index];
      landing.taken(item === undefined ? undefined : rowOf(item));
      return drawing.options.measureElement(element, entry, list);
    },
  });
  useToldLiveEnd(live, window.readBack === true, input.onLiveEnd);
  const tellsAtEnd = useCallback(
    (stands: boolean, up: boolean) => {
      judged(stands, up);
      setAtEnd(stands);
    },
    [judged],
  );
  const follow = useJump(virtualizer, reader, window.hasLater, tellsAtEnd);
  const keyed = useKeyScroll(virtualizer);
  const settled = useEndInView({
    scroller,
    virtualizer,
    reader,
    keyed,
    reachesEnd: !window.hasLater,
    whole: !landing.waits,
    rows: shown,
    endRoom,
    onAtEnd: tellsAtEnd,
  });
  const mounted = virtualizer.getVirtualItems();
  const { range } = virtualizer;
  const told = rowsInView(virtualizer, toldPlace);
  useLayoutEffect(() => {
    drawing.committed(range, mounted);
    const heights = settled ? virtualizer.itemSizeCache : null;
    above.committed(heights, mounted, firstInFlow(range, OVERSCAN_ROWS));
  });
  useLayoutEffect(() => {
    const first = virtualizer.getVirtualItemForOffset(virtualizer.scrollOffset ?? 0);
    const rests = !virtualizer.isScrolling && !keyed.awaited() && knowsItsPlace(virtualizer);
    landing.committed(rests, first?.index ?? 0);
    if (live) input.stands("end");
    else
      input.stands(rests ? edgesInView(virtualizer, mounted, shown, input.dock.current) : "moving");
  });
  const placed = usePlacement(count > 0, settled, input.continues, input.arriving);
  useEdges(scroller, virtualizer, input, window, settled && !landing.waits, live);
  const rows = [...landing.rows, ...mounted];
  const lies = (index: number) => rowLies(index, range, OVERSCAN_ROWS, told);
  const measure = useCallback(
    (node: HTMLDivElement | null, arrived: boolean) => measureMounted(virtualizer, node, arrived),
    [virtualizer],
  );
  return {
    shown,
    behind,
    startsConversation,
    virtualizer,
    rows,
    measure,
    measureWaiting: landing.measure,
    lies,
    opens: ({ index, start }) =>
      start !== undefined && lies(index) === "flow" && start >= (virtualizer.scrollOffset ?? 0),
    marks: (index) => rooms.marks(index + behind),
    live,
    placed,
    follow,
    showItem: (itemId) => {
      const index = shown.findIndex((item) => item.itemId === itemId);
      if (index !== -1) virtualizer.scrollToIndex(index, { align: "center" });
    },
  };
}

/**
 * The rows whose upper edge lies in the view, above what floats over its end (`dock`): a line that
 * goes in right before one of them would move it or the rows over it.
 */
function edgesInView(
  { scrollOffset, scrollRect }: Virtualizer<HTMLDivElement, Element>,
  mounted: readonly VirtualItem[],
  shown: readonly ConversationItem[],
  dock: HTMLElement | null,
): ReadonlySet<string> {
  const top = scrollOffset ?? 0;
  const bottom = top + (scrollRect?.height ?? 0) - (dock?.offsetHeight ?? 0);
  return new Set(
    mounted.flatMap(({ index, start }) =>
      start >= top && start < bottom && shown[index] !== undefined ? rowOf(shown[index]) : [],
    ),
  );
}

/** Tells whether the reader stands at the live end, while the window knows it otherwise (`readBack`). */
function useToldLiveEnd(live: boolean, readBack: boolean, onLiveEnd: (live: boolean) => void) {
  const standsAt = useEffectEvent(onLiveEnd);
  useEffect(() => {
    if (live === readBack) standsAt(live);
  }, [live, readBack]);
}

/**
 * The jump to the latest, which the reader asks for: it goes to the end in the commit that shows a
 * window reaching the live end, and reads the newest page (`showLatest`) from one that does not. A
 * read that fails ends the jump where the reader is.
 *
 * The commit asks for that read, by the window it shows. Asked as the jump began, a message sent
 * from far above came between the two: a window full of what was read back took it as something
 * later, with the read already answered as not needed, so nothing brought it into view.
 *
 * The reader stands at the end from that commit, and the jump says so there. Heard only at the
 * scroll's own event, a frame later, a window full of what they had read back took no message that
 * came between, so the one they had just sent stayed out of view (pli_9713a311).
 */
function useJump(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  reader: ReadersScroll,
  hasLater: boolean,
  onAtEnd: (atEnd: boolean, up: boolean) => void,
): (showLatest: ShowLatest) => void {
  const [jumps, setJumps] = useState(0);
  const jumping = useRef<ShowLatest | null>(null);
  useLayoutEffect(() => {
    const showLatest = jumping.current;
    if (showLatest === null) return;
    if (hasLater) {
      void showLatest().then((reaches) => {
        if (!reaches) jumping.current = null;
      });
      return;
    }
    jumping.current = null;
    virtualizer.scrollToEnd();
    reader.standsAt(virtualizer.scrollElement?.scrollTop ?? 0);
    onAtEnd(true, false);
  }, [virtualizer, reader, jumps, hasLater, onAtEnd]);
  return useCallback((showLatest: ShowLatest) => {
    jumping.current = showLatest;
    setJumps((jumped) => jumped + 1);
  }, []);
}

/**
 * When the list first shows: once it has settled at its end, so no frame shows its rows on the way
 * there; it then fades in. A list placed while its view still arrives shows at once, and fades with
 * it alone. One that continues a list already on screen, such as new work's first message, shows in
 * the commit that first has its rows.
 */
function usePlacement(
  hasItems: boolean,
  settled: boolean,
  continues: boolean,
  arriving: boolean,
): "now" | "arrive" | null {
  const [placed, setPlaced] = useState<"now" | "arrive" | null>(null);
  // `lervo:` marks time each step of opening a conversation for the interface harness.
  useLayoutEffect(() => {
    if (hasItems) performance.mark("lervo:conversation-rows");
  }, [hasItems]);
  useLayoutEffect(() => {
    if (placed !== null || !hasItems || !(continues || settled)) return;
    performance.mark("lervo:conversation-placed");
    // Placed after its mark above; placing it during render would skip that mark.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlaced(continues || arriving ? "now" : "arrive");
  }, [placed, hasItems, settled, continues, arriving]);
  return placed;
}
