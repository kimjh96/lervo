import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";

import styles from "./Button.module.css";

/**
 * A secondary button in a bar, such as a header's controls: quiet text or a quiet icon, or the
 * secondary fill for the action a question asks about; never outlined (ADE craft rules, 6). An icon-only button needs `label`, its
 * accessible name. The one primary action of an input card is an `IconButton` instead; a card's
 * row of text buttons takes `row`, and the one that sends now takes `primary`.
 */
export function Button(props: {
  children: ReactNode;
  /** `primary` is the accent fill, for the one action that sends now (ADE craft rules, 6). */
  variant: "quiet" | "secondary" | "primary";
  /** `sm` sits inside a line, such as a sidebar footer notice's action. */
  size?: "sm" | "md" | undefined;
  /** One of a card's row of buttons, which share one least width (ADE craft rules, 5). */
  row?: boolean | undefined;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The accessible name of an icon-only button; text buttons name themselves. */
  label?: string;
  disabled?: boolean;
  /** Takes the focus when it appears, as a question's safe answer does. */
  takesFocus?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const { takesFocus } = props;
  useEffect(() => {
    if (takesFocus === true) button.current?.focus();
  }, [takesFocus]);
  return (
    <button
      ref={button}
      type="button"
      className={styles.button}
      data-variant={props.variant}
      data-size={props.size ?? "md"}
      data-row={props.row === true ? "" : undefined}
      data-icon-only={props.label === undefined ? undefined : ""}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
