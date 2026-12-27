import { type ReactNode, type RefObject, useRef } from "react";
import { useKeptFocus } from "@lervo/ui";

import styles from "./NoticeActions.module.css";

/** A notice's buttons. They take the focus over from a pressed one that had it (`heldRef`). */
export function NoticeActions(props: { heldRef: RefObject<boolean>; children: ReactNode }) {
  const place = useRef<HTMLSpanElement>(null);
  useKeptFocus(place, props.heldRef);
  return (
    <span ref={place} className={styles.actions}>
      {props.children}
    </span>
  );
}
