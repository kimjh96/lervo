import { onItsWay } from "@lervo/ui";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * The lines the user opened or closed in the list (`toggles`), which must not move the view: a
 * line is `holding` from its toggle until the view `judge`s where it left the end, which it does
 * once the line's space has `settled`. The line keeps its place until that judgment, when the view
 * keeps the reader's row again. `opened` says whether any of those toggles since the last judgment
 * opened a line (`opens`).
 */
export function useToggledLines(
  toggles: number,
  opens: number,
  scroller: RefObject<HTMLDivElement | null>,
  /** The position the view last scrolled to itself, whose scroll event is not the user's. */
  selfScrolled: RefObject<number | null>,
): {
  holding: boolean;
  settled: boolean;
  opened: boolean;
  judge: (toggles: number, opens: number) => void;
} {
  /** The counts of toggled and opened lines the view last judged. */
  const [judged, setJudged] = useState({ toggles: 0, opens: 0 });
  /** The count of opened or closed lines whose spaces last settled. */
  const [settled, setSettled] = useState(0);
  /** Takes the toggled line's last step and lets go of its place, once the view judged it. */
  const release = useRef<(() => void) | null>(null);

  // A line the user opens or closes stays under the pointer. Its space opens over the `enter`
  // duration, and its first frames grow less than the live end's 4 px, so the view judges where
  // the line left the end only once that space settles. Judging on the first frame kept a line
  // opened at the end following it, so the line slid up the whole way (2026-12-07). Without a
  // moving space, as under reduced motion, the line's height is measured within two frames.
  //
  // The list lays out from its end, so a line's space opening in view moves everything above it
  // up, the line's own title too. Until the space settles, the view keeps the space's top edge,
  // the bottom of the line's title, where it was, in the layout of each step of the space: the one
  // scroll the view writes for the reader, for a move they made themselves. It undoes only how far
  // the layout moved that edge, which no scroll changes: a page landing above, rows mounting above,
  // and the reader's own wheel move it by nothing and keep their place. Keeping the distance from
  // the list's start instead wrote over each of them (Bora on #1678).
  useLayoutEffect(() => {
    const element = scroller.current;
    if (toggles === 0 || element === null) return;
    let current = true;
    const spaces = movingSpaces(element);
    const edge = spaces.map(spaceOf).find((space) => space !== null) ?? null;
    let laid = edge === null ? 0 : layoutTop(edge, element);
    const step = () => {
      if (edge === null || !edge.isConnected) return;
      const moved = layoutTop(edge, element) - laid;
      if (Math.abs(moved) < 1) return;
      // The browser rounds the scroll it takes, so count only what it took: adding the whole move
      // let each step's rounding add up, and the line crept 6 px over one opening in WebKit.
      const was = element.scrollTop;
      element.scrollTop = was + moved;
      laid += element.scrollTop - was;
      selfScrolled.current = element.scrollTop;
    };
    const keep = new ResizeObserver(step);
    for (const child of element.children) keep.observe(child);
    // The line keeps its place until the view judged it, and lets go in the commit of that
    // judgment, which is also where the view holds the reader's row again, so nothing between the
    // two goes unkept. Its last step runs there, in that commit's layout, for a change the observer
    // has not delivered yet. Let go once the space settled instead, a later page that landed before
    // the judgment moved the line's row with nobody to keep it (Bora on #1678).
    const own = () => {
      step();
      keep.disconnect();
    };
    release.current = own;
    const settle = () => {
      if (current) setSettled(toggles);
    };
    // A space's animation finishes as a frame starts, before that frame lays out the space's
    // final height, so the space settles in the next frame. Judged when the animation finished,
    // the line missed that last step and moved by it (41 px in WebKit).
    let frame = 0;
    const afterLayout = () =>
      (frame = requestAnimationFrame(() => (frame = requestAnimationFrame(settle))));
    if (spaces.length > 0)
      void Promise.all(spaces.map((space) => space.finished.catch(() => undefined))).then(() => {
        if (current) afterLayout();
      });
    else afterLayout();
    return () => {
      current = false;
      keep.disconnect();
      cancelAnimationFrame(frame);
      if (release.current === own) release.current = null;
    };
  }, [toggles, scroller, selfScrolled]);

  const holding = toggles !== judged.toggles;
  // Runs before the view's keep of the reader's row in the same commit, which chooses the row in
  // the layout this last step left.
  useLayoutEffect(() => {
    if (holding) return;
    release.current?.();
    release.current = null;
  }, [holding]);

  return {
    holding,
    settled: settled === toggles,
    opened: opens !== judged.opens,
    judge: useCallback((toggles: number, opens: number) => setJudged({ toggles, opens }), []),
  };
}

/**
 * The spaces moving in the list as this commit lays out: each element whose height a Web Animation
 * moves (`moveSpace`), such as a tool line's details opening, including one still held until its
 * first frame. A runtime without Web Animations has none.
 */
function movingSpaces(element: HTMLElement | null): readonly Animation[] {
  if (element === null || typeof element.getAnimations !== "function") return [];
  return element.getAnimations({ subtree: true }).filter((animation) => {
    if (!onItsWay(animation) || !(animation.effect instanceof KeyframeEffect)) return false;
    return animation.effect.getKeyframes().some((frame) => "height" in frame);
  });
}

/** The element whose height a moving space's animation moves, or null when it has none. */
function spaceOf(animation: Animation): Element | null {
  return animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
}

/**
 * Where `edge`'s top lies in the list's layout: its top in the view plus the view's scroll, which
 * a scroll leaves as it is and only a change of layout moves.
 */
function layoutTop(edge: Element, element: HTMLElement): number {
  return edge.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
}
