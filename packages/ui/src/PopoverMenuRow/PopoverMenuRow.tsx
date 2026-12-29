import type { ReactNode } from "react";

import { CheckIcon } from "../icons";
import styles from "./PopoverMenuRow.module.css";

/** The row's classes, for a suggestion that reads as a menu's row but is an option (`SuggestionList`). */
export { styles as menuRowStyles };

export interface PopoverMenuItem {
  readonly text: string;
  /** What leads the item, such as an agent's mark. */
  readonly leading?: ReactNode;
  /** One quiet line under the item's text, such as what a role does. */
  readonly detail?: string;
  /** The item's shortcut or a short note as text, such as `⌘O`, shown at its end. */
  readonly shortcut?: string;
  /** In a menu of choices that toggle, whether this one is chosen; it shows a check. */
  readonly checked?: boolean;
  readonly run: () => void;
}

/** One item of the menu. */
export function PopoverMenuRow(props: {
  item: PopoverMenuItem;
  id: string;
  active: boolean;
  multiple: boolean;
  onPoint: () => void;
  onChoose: () => void;
}) {
  const { item } = props;
  return (
    <button
      id={props.id}
      type="button"
      role={props.multiple ? "menuitemcheckbox" : "menuitem"}
      aria-checked={props.multiple ? item.checked === true : undefined}
      tabIndex={-1}
      className={styles.item}
      data-active={props.active ? "" : undefined}
      onPointerEnter={props.onPoint}
      onClick={props.onChoose}
    >
      {/* motion: Fixed parts */}
      {item.leading === undefined ? null : <span className={styles.leading}>{item.leading}</span>}
      {/* motion: Fixed parts */}
      {item.detail === undefined ? (
        <span>{item.text}</span>
      ) : (
        <span className={styles.texts}>
          <span>{item.text}</span>
          <span className={styles.detail}>{item.detail}</span>
        </span>
      )}
      {/* motion: Fixed parts */}
      {item.shortcut === undefined ? null : (
        <span className={styles.shortcut}>{item.shortcut}</span>
      )}
      {/* motion: Fixed parts */}
      {props.multiple ? (
        <span className={styles.check} data-checked={item.checked === true ? "" : undefined}>
          <CheckIcon size="sm" />
        </span>
      ) : null}
    </button>
  );
}
