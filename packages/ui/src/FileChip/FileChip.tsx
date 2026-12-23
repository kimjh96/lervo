import styles from "./FileChip.module.css";
import { CloseIcon, FolderIcon } from "../icons";

/**
 * A file attached to a message by path: a type badge, its name, and a line under it, such as the
 * folder it is in (file mockup, "A"). `tray` is the size beside image thumbnails in an input card,
 * `message` the size in a sent message's bubble. Opening it shows the file in Finder; a missing
 * file is faint and does not open. With `onRemove`, a remove button shows on hover and focus.
 * The button's accessible name is the words it shows, its name and the line under it, so what a
 * person reads is what they can say to it; the badge repeats the name's extension and is hidden.
 * Without its `edge`, as in an input card's tray, it stands on a quiet fill alone.
 */
export function FileChip(props: {
  name: string;
  /** The line under the name, such as `Downloads · 84 KB`. */
  detail: string;
  /** The extension the badge shows, such as `PDF`; ignored for a folder. */
  badge: string;
  folder?: boolean | undefined;
  missing?: boolean | undefined;
  size: "tray" | "message";
  /** Whether it draws its edge; true unless given. */
  edge?: boolean | undefined;
  /** The whole path, which shows as the chip's tooltip. */
  path?: string | undefined;
  onOpen: () => void;
  removeLabel?: string | undefined;
  onRemove?: (() => void) | undefined;
}) {
  return (
    <span
      className={styles.chip}
      data-size={props.size}
      data-edgeless={props.edge === false ? "" : undefined}
      data-missing={props.missing ? "" : undefined}
    >
      <button
        type="button"
        className={styles.open}
        title={props.path}
        disabled={props.missing}
        onClick={props.onOpen}
      >
        <span
          className={styles.badge}
          data-folder={props.folder ? "" : undefined}
          aria-hidden="true"
        >
          {props.folder ? <FolderIcon size="lg" /> : props.badge}
        </span>
        <span className={styles.text}>
          <span className={styles.name}>{props.name}</span>
          <span className={styles.detail}>{props.detail}</span>
        </span>
      </button>
      {/* motion: Fixed parts */}
      {props.onRemove === undefined ? null : (
        <button
          type="button"
          className={styles.remove}
          aria-label={props.removeLabel}
          onClick={props.onRemove}
        >
          <CloseIcon size="sm" />
        </button>
      )}
    </span>
  );
}
