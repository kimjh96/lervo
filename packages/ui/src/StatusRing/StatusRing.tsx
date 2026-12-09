import type { ReactNode } from "react";
import { useRef, useState } from "react";

import { useBreath } from "../motion";

import styles from "./StatusRing.module.css";

export type RingTone = "working" | "background" | "attention";

/**
 * A thin ring around an agent's mark: blue and breathing while the agent works, blue and still at
 * the breath's faintest while only work it left runs in the background, and amber and still while
 * it needs the person (ADE motion, "Working status" and "Needs-you status"). The ring fades
 * in and out in its last color, breathes on the one phase every breath shares, and carries the
 * status as text for assistive technology.
 */
export function StatusRing(props: {
  tone: RingTone | null;
  label: string | null;
  children: ReactNode;
}) {
  // The last tone stays, so a ring that leaves fades out in the color it had.
  const [last, setLast] = useState<RingTone>(props.tone ?? "working");
  if (props.tone !== null && props.tone !== last) setLast(props.tone);
  const shown = props.tone !== null && props.label !== null;
  // Its breath keeps the phase every breath on the screen shares.
  const ring = useRef<HTMLSpanElement>(null);
  useBreath(ring, shown && props.tone === "working");
  return (
    <span
      ref={ring}
      className={styles.ring}
      data-tone={props.tone ?? last}
      data-shown={shown ? "" : undefined}
      role={shown ? "img" : undefined}
      aria-label={shown ? (props.label ?? undefined) : undefined}
    >
      {props.children}
    </span>
  );
}
