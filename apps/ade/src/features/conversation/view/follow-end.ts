import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { endScroll, fromEnd, jumpTurn, LIVE_END_PX } from "./live-end";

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
 *
 * A jump from a window that ends before the live end waits for the newest page: the view is not
 * live until that window commits, so the jump moves the view in that commit, once. A reader who
 * leaves the end before it commits drops the jump (Bora on pli_3ad6d6d7: a jump from 2000 px up
 * stayed there, following). The jump belongs to its read of that page: a read that fails ends the
 * jump where the reader is, no longer following, so no later commit that turns the view live, such
 * as a later page the reader scrolls to, lands it under their moving hand (Bora on pli_3ad6d6d7 at
 * e4f6b197d). The jump shows that failure.
 */
export function useFollowEnd(input: {
  scroller: RefObject<HTMLDivElement | null>;
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>;
  /** Whether the reader moved the view by a scroll the view has not heard yet. */
  unheardRef: RefObject<() => boolean>;
  /** Whether the view follows the end: the reader has not left it since the last jump or return. */
  following: boolean;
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
}): (read: Promise<boolean>) => void {
  const { scroller, selfScrolled, unheardRef, setFollowing } = input;
  const { holding, settled, toggles, opens } = input.lines;
  /** Counts the jumps to the latest, each a move to the end once the view is live. */
  const [jumps, setJumps] = useState(0);
  /** Whether a jump has not moved the view yet, as it waits for the newest page. */
  const waiting = useRef(false);
  /** The newest jump, by its count: only its read's failure ends the jump that waits. */
  const latest = useRef(0);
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
  }, [scroller, holding, settled, toggles, opens]);
  const land = useEffectEvent((element: HTMLDivElement) => {
    if (!waiting.current) return;
    const turn = jumpTurn({ following: input.following, live: input.live, holding });
    if (turn === "wait") return;
    waiting.current = false;
    if (turn === "land" && !unheardRef.current()) toEnd(element, selfScrolled);
  });
  // A jump lands in the commit where the view is live: at once from the newest window, or in the
  // commit that shows it. A settled line moves the view itself, so a jump waits while one is held.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null) land(element);
  }, [scroller, jumps, input.live, input.following, holding]);
  return (read) => {
    latest.current += 1;
    const jump = latest.current;
    waiting.current = true;
    setFollowing(true);
    setJumps((jumped) => jumped + 1);
    void read.then((shown) => {
      if (shown || jump !== latest.current || !waiting.current) return;
      waiting.current = false;
      setFollowing(false);
    });
  };
}

/** Moves the view to the list's end, a scroll of the view's own that the user's scroll ignores. */
export function toEnd(element: HTMLElement, selfScrolled: RefObject<number | null>): void {
  const end = endScroll(element);
  if (element.scrollTop === end) return;
  element.scrollTop = end;
  selfScrolled.current = end;
}
