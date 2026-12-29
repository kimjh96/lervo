import type { ReactNode } from "react";

import { choiceFieldStyles } from "../choice-field";
import { ChevronDownIcon } from "../icons";
import styles from "./ChooserField.module.css";

/**
 * A choice the platform makes in its own panel, such as a folder: what is chosen, with its icon,
 * on a button that opens the panel. Its `title` shows the whole choice when the words are cut.
 */
export function ChooserField(props: {
  disabled?: boolean | undefined;
  icon?: ReactNode;
  title?: string | undefined;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`${choiceFieldStyles.field} ${styles.chooser}`}
      title={props.title}
      disabled={props.disabled}
      onClick={props.onChoose}
    >
      {props.icon}
      <span className={styles.choice}>{props.children}</span>
      <ChevronDownIcon size="sm" />
    </button>
  );
}
