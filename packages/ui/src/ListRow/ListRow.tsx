import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import styles from "./ListRow.module.css";
import { RowLeading } from "../RowLeading";

/**
 * A row of a navigation list, such as the workspace list: a label that truncates, with an
 * optional icon before it and a status or shortcut after it. The current row is raised; a quiet
 * row reads in the secondary color.
 * A row without an action, such as an agent before its profile opens, is a plain row rather than a
 * button, so it is never announced or focused as one.
 */
export function ListRow(props: {
  label: ReactNode;
  current: boolean;
  quiet?: boolean | undefined;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Set on a row that shows or hides a list below it, such as the project switcher. */
  expanded?: boolean;
  /** The row's accessible name when the label alone does not say what it does. */
  accessibleName?: string | undefined;
  /** The whole of a label that may be cut, shown while the pointer rests on the row. */
  tooltip?: string | undefined;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Keys the row handles beyond activation, such as the arrows that fold an `expanded` row. */
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const content = (
    <>
      {/* motion: Fixed parts */}
      {props.leading === undefined ? null : <RowLeading>{props.leading}</RowLeading>}
      <span className={styles.label}>{props.label}</span>
      {props.trailing}
    </>
  );
  if (props.onClick === undefined)
    return (
      <div
        className={styles.row}
        data-static=""
        data-quiet={props.quiet === true ? "true" : undefined}
      >
        {content}
      </div>
    );
  return (
    <button
      type="button"
      className={styles.row}
      data-quiet={props.quiet === true ? "true" : undefined}
      aria-current={props.current ? "page" : undefined}
      aria-expanded={props.expanded}
      aria-label={props.accessibleName}
      title={props.tooltip}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.onContextMenu}
      onKeyDown={props.onKeyDown}
    >
      {content}
    </button>
  );
}
