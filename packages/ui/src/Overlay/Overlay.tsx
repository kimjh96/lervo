import { useCallback, useEffect, useRef } from "react";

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
 * What a dialog's layer draws behind what it holds: the window blurred by the blur's radius and a
 * veil of the glass tint over it, which `image` makes stronger. A press on the veil is a press
 * outside the overlay. Closing ends when the blur has eased out, which every dialog's closing runs,
 * or after `CLOSE_FALLBACK_MS` in a window that runs no animation, such as a hidden one (ADE
 * performance, "Work only for what the user sees"); either way `onClosed` runs once. Under reduced
 * motion the closing lasts no time (ADE motion, principle 9), so it ends at once, the same way.
 */
export function OverlayBackdrop(props: {
  veil: "dialog" | "image";
  closing: boolean;
  onOutside: () => void;
  onClosed: () => void;
}) {
  const { closing } = props;
  const onClosed = useRef(props.onClosed);
  useEffect(() => {
    onClosed.current = props.onClosed;
  });
  const closed = useRef(false);
  const end = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    onClosed.current();
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(end, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [closing, end]);
  return (
    <>
      <div
        className={styles.blur}
        // Glass, though every overlay portals it out of any view, whose crossing keeps it whole.
        data-glass=""
        onAnimationEnd={(event) => {
          if (closing && event.target === event.currentTarget) end();
        }}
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
