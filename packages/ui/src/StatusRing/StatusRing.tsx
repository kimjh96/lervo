import type { ReactNode } from "react";
import { useState } from "react";
import { motion } from "@lervo/design-tokens";

import styles from "./StatusRing.module.css";
import { type StatusTone, useStrength } from "../motion";

export type RingTone = StatusTone;

/**
 * A thin ring around an agent's mark: blue and breathing while the agent works, blue and still at
 * the breath's faintest while only work it left runs in the background, and amber and still while
 * it needs the person (ADE motion, "Working status" and "Needs-you status"). The ring fades
 * in and out in its last color, and carries the status as text for assistive technology.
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
  // A ring that goes fades from the strength it had.
  const ring = useStrength<HTMLSpanElement>(
    shown ? props.tone : null,
    shown ? motion.enterMs : motion.leaveMs,
    "::after",
  );
  return (
    <span
      ref={ring}
      className={styles.ring}
      data-tone={props.tone ?? last}
      role={shown ? "img" : undefined}
      aria-label={shown ? (props.label ?? undefined) : undefined}
    >
      {props.children}
    </span>
  );
}
