// When what opened a floating surface is no longer where the surface hangs from (Lervo ADE motion,
// "Overlays: command palette, menus, popovers"). The surface is fixed in the window, so it cannot
// follow its opener through a scroll in the frame the scroll paints: WebKit scrolls on its own
// thread before the page hears of it, and the surface would trail its opener. It closes instead,
// as a macOS menu never outlives the control it came from.
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

/**
 * Whether `opener` is gone from where a surface hangs: it left the page, or it, or a box around
 * it, went inert, as the working line does while the person reads earlier turns.
 */
export function openerGone(opener: Element): boolean {
  return !opener.isConnected || opener.closest("[inert]") !== null;
}

/** Calls `check` when `inert` changes anywhere: it can land on any box, and changes rarely. */
function watchInert(check: () => void): () => void {
  const inert = new MutationObserver(check);
  inert.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["inert"],
    subtree: true,
  });
  return () => inert.disconnect();
}

/**
 * Whether a surface can hang from `opener`: there is one, and it is not gone (`openerGone`). A
 * surface that opens by itself, not by a press on its opener, waits for this, since one opened from
 * a gone opener closes before anyone sees it (`useOpenerAway`).
 */
export function useOpenerThere(opener: Element | null): boolean {
  const subscribe = useCallback(
    (changed: () => void) => (opener === null ? () => {} : watchInert(changed)),
    [opener],
  );
  return useSyncExternalStore(subscribe, () => opener !== null && !openerGone(opener));
}

/**
 * Whether a scroll of `scrolled`, the scroll event's target, moved `opener`: the page's own scroll
 * moves everything, and a scrolling box moves what it holds.
 */
export function scrollMoves(scrolled: EventTarget | null, opener: Element): boolean {
  return scrolled instanceof Document || (scrolled instanceof Node && scrolled.contains(opener));
}

/**
 * Calls `away` while `open` when the opener `opener` returns is gone (`openerGone`) or a scroll
 * moved it (`scrollMoves`). A scroll elsewhere, such as the conversation following its live end
 * under the working line, or the surface's own rows, leaves it open. `away` commits before the
 * frame the scroll paints, so the surface starts to leave in that frame rather than stand whole
 * for one frame where its opener was.
 */
export function useOpenerAway(opener: () => Element | null, open: boolean, away: () => void): void {
  const latest = useRef({ opener, away });
  useEffect(() => {
    latest.current = { opener, away };
  });
  useEffect(() => {
    if (!open) return;
    const element = latest.current.opener();
    if (element === null) return;
    const leave = () => flushSync(() => latest.current.away());
    const check = () => {
      if (openerGone(element)) leave();
    };
    const onScroll = (event: Event) => {
      if (openerGone(element) || scrollMoves(event.target, element)) leave();
    };
    const unwatch = watchInert(check);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    // An opener already gone as the surface opens: React commits it with this effect's own.
    if (openerGone(element)) latest.current.away();
    return () => {
      unwatch();
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [open]);
}
