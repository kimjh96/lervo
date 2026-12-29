import { useEffect, useState } from "react";
import { motion } from "@lervo/design-tokens";

import { Presence } from "../Presence";
import { useEmptyLayer } from "../presence-layers";
import styles from "./Waiting.module.css";
import { SweepingWords } from "../SweepingWords";

/**
 * A wait Lervo names, where it happens (ADE design patterns, "Waiting"): in place of the control
 * an action came from, such as "Stopping the session", where a view's content will appear, such
 * as "Opening the conversation". It names the activity without an ellipsis and carries the working
 * line's highlight, so every wait looks alike. It shows nothing until `motion.duration.wait`
 * passes, because most waits end sooner and a line that flashes for a few frames reads as a fault.
 * A wait that ends before then never shows, and does not hold its place from what comes next.
 * A new label crossfades with the old one in place, so the steps of one action read as one line.
 * The sidebar footer's waits are footer notices instead.
 */
export function Waiting(props: {
  label: string;
  /**
   * Where the words stay while their space opens: `end` suits a header's controls, whose place
   * keeps its right edge, and `center` a wait in the middle of a view, so the words stand still
   * instead of spilling out past the space as it grows.
   */
  justify?: "start" | "end" | "center";
  /**
   * Whether the parent holds the wait's space, as a view that opens behind it does: the words only
   * fade in and out, and no space opens or closes for them (`Presence`).
   */
  held?: boolean;
  className?: string | undefined;
}) {
  const [shown, setShown] = useState(false);
  const { leaving } = useEmptyLayer(!shown);
  useEffect(() => {
    if (leaving) return;
    const timer = setTimeout(() => setShown(true), motion.waitMs);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <span className={[styles.waiting, props.className].filter(Boolean).join(" ")} role="status">
      <Presence as="span" contentKey={props.label} justify={props.justify} held={props.held}>
        {shown ? <SweepingWords>{props.label}</SweepingWords> : null}
      </Presence>
    </span>
  );
}
