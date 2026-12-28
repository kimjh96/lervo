import styles from "./Overlay.module.css";
import { useOverlayClosing } from "./overlay-motion";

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
