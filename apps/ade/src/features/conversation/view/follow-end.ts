import { type RefObject, useEffectEvent, useLayoutEffect, useState } from "react";
import { endScroll, fromEnd, LIVE_END_PX } from "./live-end";

/**
 * The view's own moves to the list's end (ADE motion, "Following the stream"). While following,
 * the newest text stays in view, and a jump to the latest goes to the end. Once a line the user
 * opened or closed settles, an opened line that leaves the end below the view means the user is
 * reading, and the view stops following until they return to the end.
 *
 * Growth writes nothing: the list grows at its end in a reversed column, which keeps a reader's
 * distance from the end, so a reader at the end stays there and one in the live end's margin stays
 * in it. A write on growth took the pixels a reader still had to the end while their hand moved
 * (past-end scene, scrollTop 296 to 298, 17 ms after their step), and raced a move up the view had
 * not heard yet (Bora on pli_4daf09fb). Only a jump and a settled line move the view. Returns the
 * jump to the end, which starts following.
 */
export function useFollowEnd(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  /** Whether the reader moved the view by a scroll the view has not heard yet. */
  unheardRef: RefObject<() => boolean>;
  live: boolean;
  /** The lines the user opened or closed, as `useToggledLines` tells them. */
  lines: {
    holding: boolean;
    settled: boolean;
    opened: boolean;
    judge: (toggles: number, opens: number) => void;
    toggles: number;
    opens: number;
  };
  setFollowing: (following: boolean) => void;
}): () => void {
  const { scroller, selfScrolled, unheardRef, setFollowing } = input;
  const { holding, settled, toggles, opens } = input.lines;
  /** Counts the jumps to the latest, each a move to the end once it commits. */
  const [jumps, setJumps] = useState(0);
  const follow = useEffectEvent((element: HTMLDivElement) => {
    const { live } = input;
    const { opened, judge } = input.lines;
    if (holding) {
      if (!settled) return;
      judge(toggles, opens);
      // Only opened details push the end away: text that arrived while the space moved grows the
      // end too, so a line only closed keeps following, and the next run follows that text to the
      // end.
      if (live && opened && fromEnd(element) > LIVE_END_PX) setFollowing(false);
      return;
    }
    // The browser reports a scroll in the next frame it renders, after this commit: a reader's move
    // up that the view has not heard yet decides, and a later jump goes to the end.
    if (live && !unheardRef.current()) toEnd(element, selfScrolled);
  });
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null) follow(element);
  }, [scroller, holding, settled, toggles, opens, jumps]);
  return () => {
    setFollowing(true);
    setJumps((jumped) => jumped + 1);
  };
}

/** Moves the view to the list's end, a scroll of the view's own that the user's scroll ignores. */
export function toEnd(element: HTMLElement, selfScrolled: RefObject<number | null>): void {
  const end = endScroll(element);
  if (element.scrollTop === end) return;
  element.scrollTop = end;
  selfScrolled.current = end;
}
