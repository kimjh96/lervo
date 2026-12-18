import { motion } from "@lervo/design-tokens";
import type { ConversationItem } from "@lervo/session-host-contract";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  createContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import type { ConversationWindow } from "../model/window";
import { standsAtEnd } from "./live-end";

/**
 * Whether the list holds a row for the reader: it holds what it shows, and the row stands below the
 * middle of the view, where the reader reads (`holdsRow`). A streaming reply's pace, which reveals
 * text that already arrived, waits while this holds, so the reply grows below the reader only once
 * they return to the end.
 */
export const ReaderHolds = createContext(false);

/** The view the rows render at: whether the list holds, the scroll from its end, and the height. */
export interface ReaderView {
  readonly holding: boolean;
  readonly offset: number;
  readonly view: number;
}

/**
 * Whether the list, holding what it shows, holds the row whose bottom stands `start` px from the
 * list's end, with the view's bottom `offset` px from it and the view `view` px tall. The list lays
 * out from its end, so a row's growth moves only the rows above it: a row whose bottom stands above
 * the middle of the view, where the reader reads, grows above them and moves nothing they read.
 * Holding every row froze a reply that grew above the reader's row (layout check, "a row that grows
 * above the reader's middle row").
 */
export function holdsRow({ holding, offset, view }: ReaderView, start: number): boolean {
  return holding && start < offset + view / 2;
}

/**
 * Whether `now` holds any of the rows whose bottoms stand at `starts` otherwise than the view they
 * rendered at (`judged`) did (`holdsRow`).
 */
export function holdChanges(
  judged: ReaderView,
  starts: Iterable<number>,
  now: ReaderView,
): boolean {
  for (const start of starts) if (holdsRow(judged, start) !== holdsRow(now, start)) return true;
  return false;
}

/** What the list shows while it holds for the reader, and what it owes them below its end. */
export interface Held {
  readonly window: ConversationWindow;
  /**
   * The items the list showed below its end that the window dropped for an earlier page
   * (`applyPage`), in order, and that a later page has not brought back: the list keeps their room
   * (`laterRoom`), so they take it again as they land.
   */
  readonly owed: readonly ConversationItem[];
}

/** No item owed. */
const NONE: readonly ConversationItem[] = [];

/**
 * What the list shows of `current` while it holds `shown` for the reader: the items an earlier page
 * adds before the first item it shows, then every item it shows that `current` still holds at its
 * end, each as `current` has it, with the flags of `current`, so a reconnect's gap after them still
 * asks for and waits on the later pages. The items the agent adds at the live end and the later
 * pages that land wait, but for the rows the window dropped below the reader for an earlier page,
 * which land back into the room they left (`owed`). An item that changes in place shows its change,
 * and a reply that streams below the reader waits by its row (`ReaderHolds`). The window drops none
 * of the rows read while the reader is away (`readBack`), so a `current` that shares no item with
 * `shown` is another place in the conversation, as after a jump, and shows as it is.
 */
export function heldWindow(shown: Held, current: ConversationWindow): Held {
  const ids = new Set(shown.window.items.map((item) => item.itemId));
  const at = current.items.findIndex((item) => ids.has(item.itemId));
  if (at === -1) return { window: current, owed: NONE };
  const last = current.items.at(-1)?.itemId;
  const end = shown.window.items.findIndex((item) => item.itemId === last);
  const kept = end === -1 ? shown.window.items : shown.window.items.slice(0, end + 1);
  const now = new Map(current.items.slice(at).map((item) => [item.itemId, item]));
  const held = kept.map((item) => now.get(item.itemId) ?? item);
  const owing =
    kept.length === shown.window.items.length
      ? shown.owed
      : [...shown.window.items.slice(kept.length), ...shown.owed];
  const back = landedBack(current.items, kept.at(-1)?.itemId, owing);
  // Unchanged, it stays the array it was, so the list holds it without rendering again.
  const same =
    back.length === 0 &&
    held.length === shown.window.items.length &&
    held.every((item, index) => item === shown.window.items[index]);
  const rows = same ? shown.window.items : [...held, ...back];
  const items = at === 0 ? rows : [...current.items.slice(0, at), ...rows];
  return {
    window: { ...current, items },
    owed: back.length === 0 ? owing : owing.slice(back.length),
  };
}

/**
 * The items of `items` after the one `after` names that are the first of `owed`, in its order: the
 * rows a later page brings back, each as the page has it.
 */
function landedBack(
  items: readonly ConversationItem[],
  after: string | undefined,
  owed: readonly ConversationItem[],
): readonly ConversationItem[] {
  if (owed.length === 0) return NONE;
  const from = items.findIndex((item) => item.itemId === after) + 1;
  if (from === 0) return NONE;
  let count = 0;
  while (count < owed.length && items[from + count]?.itemId === owed[count]?.itemId) count += 1;
  return items.slice(from, from + count);
}

/** The reader's own inputs that start their scroll before the scroll event a frame later. */
const READER_INPUTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/**
 * The window the list shows (ADE motion, "Following the stream"). The list lays out from its end, so
 * the browser keeps the reader's place for every change above them, but a change below them moves
 * every row they read: the reply an agent streams at the live end and the items it adds there grew
 * below a reader who left the end, and the list's size adjustment wrote the scroll over theirs as
 * they scrolled (pli_43039226).
 *
 * So from the reader's first input or scroll away from the end until they stand at the end again,
 * the list holds what it showed and takes only the earlier items a page adds above it
 * (`heldWindow`), and `holding` tells the rows' own growth (`ReaderHolds`). Their input holds at
 * once, before the browser's scroll event a frame later, so nothing that arrives in that frame
 * grows under them. Once the reader rests at the end (`motion.scrollRestMs`), what waited lands
 * there, and the list follows it.
 */
export function useHeldWindow(
  current: ConversationWindow,
  scroller: RefObject<HTMLDivElement | null>,
): {
  readonly window: ConversationWindow;
  readonly holding: boolean;
  /** The rows the list owes the reader below its end (`Held.owed`). */
  readonly owed: readonly ConversationItem[];
} {
  // What the list showed last, which the reader's input holds.
  const shown = useRef(current);
  const [hold, setHold] = useState<Held | null>(null);
  useReaderAway(scroller, shown, setHold);
  const next = useMemo(() => (hold === null ? null : heldWindow(hold, current)), [hold, current]);
  // Holds what it shows now, so the next window is measured against it.
  if (
    hold !== null &&
    next !== null &&
    (next.window.items !== hold.window.items ||
      next.window.hasLater !== hold.window.hasLater ||
      next.owed !== hold.owed)
  )
    setHold(next);
  const window = next?.window ?? current;
  useLayoutEffect(() => {
    shown.current = window;
  });
  return { window, holding: hold !== null, owed: next?.owed ?? NONE };
}

/**
 * Holds what the list showed from the reader's input on the scroller, or from a scroll that leaves
 * the end, and lets go once the reader rests at the end (`motion.scrollRestMs`), whether they
 * scrolled there or pressed a key there: what landed at a scroll into the end, before it rested,
 * grew below a reader still moving. A press holds only on the scroller
 * itself, its scroll bar; a press on a row presses a line or a control there.
 */
function useReaderAway(
  scroller: RefObject<HTMLDivElement | null>,
  shown: RefObject<ConversationWindow>,
  setHold: Dispatch<SetStateAction<Held | null>>,
): void {
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const rested = () => {
      rest = undefined;
      if (standsAtEnd(element)) setHold(null);
    };
    const away = () => {
      const what = shown.current;
      // Committed within the input's own task, so nothing that arrives after it renders unheld.
      flushSync(() => setHold((hold) => hold ?? { window: what, owed: NONE }));
      clearTimeout(rest);
      rest = setTimeout(rested, motion.scrollRestMs);
    };
    const input = (event: Event) => {
      if (event.type !== "pointerdown" || event.target === element) away();
    };
    const scrolled = () => {
      if (!standsAtEnd(element)) {
        away();
        return;
      }
      clearTimeout(rest);
      rest = setTimeout(rested, motion.scrollRestMs);
    };
    for (const name of READER_INPUTS) element.addEventListener(name, input, { passive: true });
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      clearTimeout(rest);
      for (const name of READER_INPUTS) element.removeEventListener(name, input);
      element.removeEventListener("scroll", scrolled);
    };
  }, [scroller, shown, setHold]);
}
