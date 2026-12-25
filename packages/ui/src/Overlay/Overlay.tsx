import { type AnimationEvent, useCallback, useEffect, useRef } from "react";

import styles from "./Overlay.module.css";

/**
 * The classes of the one overlay motion (ADE motion, "Overlays"): `layer` for a dialog's layer,
 * `glass` for glass that opens and closes, `content` for what it holds, and `picture` for a held
 * image that is both. The overlay's root marks its closing with `data-closing`.
 */
export { styles as overlayStyles };

/** Longer than the closing: an overlay whose window runs no animation still closes after it. */
const CLOSE_FALLBACK_MS = 400;

/**
 * Ends an overlay's closing once: when the element that runs the closing finishes its animation,
 * or after `CLOSE_FALLBACK_MS` in a window that runs no animation, such as a hidden one (ADE
 * performance, "Work only for what the user sees"), or when no closing animation reaches the
 * element at all. An overlay that waited only for its animation stayed on screen for good when its
 * class lost the closing (2026-12-09: mention suggestions after the menu's motion moved to
 * `glass`). `onAnimationEnd` goes on the element that runs the closing; a descendant's animation
 * that bubbles to it never ends the closing.
 */
export function useOverlayClosing(closing: boolean, onClosed: () => void) {
  const latest = useRef(onClosed);
  useEffect(() => {
    latest.current = onClosed;
  });
  const closed = useRef(false);
  const end = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    latest.current();
  }, []);
  useEffect(() => {
    if (!closing) {
      closed.current = false;
      return;
    }
    const timer = window.setTimeout(end, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [closing, end]);
  return {
    onAnimationEnd: (event: AnimationEvent) => {
      if (closing && event.target === event.currentTarget) end();
    },
  };
}

/**
 * What a dialog's layer draws behind what it holds: the window blurred by the blur's radius and a
 * veil of the glass tint over it, which `image` makes stronger. A press on the veil is a press
 * outside the overlay. Closing ends when the blur has eased out, which every dialog's closing runs,
 * or after the fallback (`useOverlayClosing`); either way `onClosed` runs once. Under reduced
 * motion the closing lasts no time (ADE motion, principle 9), so it ends at once, the same way.
 */
export function OverlayBackdrop(props: {
  veil: "dialog" | "image";
  closing: boolean;
  onOutside: () => void;
  onClosed: () => void;
}) {
  const closing = useOverlayClosing(props.closing, props.onClosed);
  return (
    <>
      <div
        className={styles.blur}
        // Glass, though every overlay portals it out of any view, whose crossing keeps it whole.
        data-glass="backdrop"
        onAnimationEnd={closing.onAnimationEnd}
      />
      <div
        className={styles.veil}
        data-veil={props.veil}
        aria-hidden="true"
        onPointerDown={props.onOutside}
      />
    </>
  );
}
