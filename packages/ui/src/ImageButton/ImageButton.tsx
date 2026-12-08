import { Presence } from "../Presence";

import styles from "./ImageButton.module.css";

/**
 * An image that opens at full size when pressed: a thumbnail in an input card's tray, or an image
 * in a message (Lervo ADE sessions, "Images in a message"). The image is the whole button, with
 * the card's corners. Under the pointer it brightens a step, held down it darkens one, as a photo
 * does, and the keyboard's focus rings it. Until `src` is read, a quiet fill holds its place, and
 * the button already carries the image's text, so it is named while the image loads.
 */
export function ImageButton(props: {
  /** The image to draw; `undefined` while it is still being read. */
  src: string | undefined;
  /** The image's text, which names the button. */
  alt: string;
  /**
   * Whether an image that arrives after the button first showed fades in. An image already read
   * with its message, as in loaded history, shows with its place (ADE motion, principle 8).
   */
  fadeIn?: boolean;
  /** Still being prepared: drawn faint, and not yet pressable. */
  disabled?: boolean;
  /** The size it shows at, in pixels; without one it fills the place that holds it. */
  width?: number;
  height?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.button}
      style={{ width: props.width, height: props.height }}
      aria-label={props.alt}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {/* The button holds the image's place, so only the image fades. The button's label names
          it; the image keeps its text for a copy or a drag. */}
      <Presence as="span" held fill enterOnMount={props.fadeIn ?? false} className={styles.place}>
        {props.src === undefined ? null : (
          <img className={styles.image} src={props.src} alt={props.alt} />
        )}
      </Presence>
    </button>
  );
}
