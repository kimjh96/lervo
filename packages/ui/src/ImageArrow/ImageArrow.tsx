import type { ReactNode } from "react";

import { ChevronLeftIcon, ChevronRightIcon } from "../icons";
import styles from "./ImageArrow.module.css";
import { Presence } from "../Presence";

/**
 * An arrow to the previous or next image. At the first or last image it fades out in its held
 * place, and back in when there is one to go to (ADE motion, "Coming and going").
 */
export function ImageArrow(props: {
  side: "previous" | "next";
  label: string;
  shown: boolean;
  onGo: () => void;
}) {
  const icon: ReactNode =
    props.side === "previous" ? <ChevronLeftIcon size="lg" /> : <ChevronRightIcon size="lg" />;
  return (
    <Presence
      held
      dwell={false}
      enterOnMount={false}
      as="span"
      className={`${styles.arrowPlace} ${styles[props.side]}`}
    >
      {props.shown ? (
        <button
          type="button"
          className={styles.arrow}
          aria-label={props.label}
          onClick={props.onGo}
        >
          {icon}
        </button>
      ) : null}
    </Presence>
  );
}
