import { motion } from "@lervo/design-tokens";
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

/**
 * Whether the list, holding what it shows, holds the row whose bottom stands `start` px from the
 * list's end, with the view's bottom `offset` px from it and the view `view` px tall. The list lays
 * out from its end, so a row's growth moves only the rows above it: a row whose bottom stands above
 * the middle of the view, where the reader reads, grows above them and moves nothing they read.
 * Holding every row froze a reply that grew above the reader's row (layout check, "a row that grows
 * above the reader's middle row").
 */
export function holdsRow(holding: boolean, start: number, offset: number, view: number): boolean {
  return holding && start < offset + view / 2;
}

/**
 * What the list shows of `current` while it holds `shown` for the reader: the items an earlier page
 * adds before the first item it shows, then every item it shows, each as `current` has it, with
 * the flags of `current`, so a reconnect's gap after them still asks for and waits on the later
 * pages. The items the agent adds at the live end and the later pages that land wait; an item that
 * changes in place shows its change, and a reply that streams below the reader waits by its row
 * (`ReaderHolds`). A `current` that shares no item with `shown` is another place in the
 * conversation, as after a jump, and shows as it is.
 *
 * `dropped` tells that `current` no longer has the oldest items the list shows. `current` drops
 * only its oldest items, and the items it adds before them show first, so it dropped an item the
 * list holds exactly when its first item is not the list's.
 */
export function heldWindow(
  shown: ConversationWindow,
  current: ConversationWindow,
): { readonly window: ConversationWindow; readonly dropped: boolean } {
  const ids = new Set(shown.items.map((item) => item.itemId));
  const at = current.items.findIndex((item) => ids.has(item.itemId));
  if (at === -1) return { window: current, dropped: false };
  const now = new Map(current.items.slice(at).map((item) => [item.itemId, item]));
  const held = shown.items.map((item) => now.get(item.itemId) ?? item);
  // Unchanged, it stays the array it was, so the list holds it without rendering again.
  const same = held.every((item, index) => item === shown.items[index]);
  const kept = same ? shown.items : held;
  const items = at === 0 ? kept : [...current.items.slice(0, at), ...kept];
  return { window: { ...current, items }, dropped: items[0]?.itemId !== current.items[0]?.itemId };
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
 * (`heldWindow`); `holding` tells the rows' own growth (`ReaderHolds`), and `dropped` tells that
 * `current` no longer has the oldest items it shows. Their input holds at once,
 * before the browser's scroll event a frame later, so nothing that arrives in that frame grows under
 * them. Once the reader rests at the end (`motion.scrollRestMs`), what waited lands there, and the
 * list follows it.
 */
export function useHeldWindow(
  current: ConversationWindow,
  scroller: RefObject<HTMLDivElement | null>,
): {
  readonly window: ConversationWindow;
  readonly holding: boolean;
  readonly dropped: boolean;
} {
  // What the list showed last, which the reader's input holds.
  const shown = useRef(current);
  const [hold, setHold] = useState<ConversationWindow | null>(null);
  useReaderAway(scroller, shown, setHold);
  const held = useMemo(
    () => (hold === null ? { window: current, dropped: false } : heldWindow(hold, current)),
    [hold, current],
  );
  const next = held.window;
  // Holds what it shows now, so the next window is measured against it.
  if (hold !== null && (next.items !== hold.items || next.hasLater !== hold.hasLater))
    setHold(next);
  useLayoutEffect(() => {
    shown.current = next;
  });
  return { window: next, holding: hold !== null, dropped: held.dropped };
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
  setHold: Dispatch<SetStateAction<ConversationWindow | null>>,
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
      flushSync(() => setHold((hold) => hold ?? what));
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
