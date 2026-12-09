import { useContext, useEffect, useState } from "react";
import { motion } from "@lervo/design-tokens";

import { HoldsWait, LayerLeaves } from "../motion";
import { Presence } from "../Presence";
import styles from "./Waiting.module.css";
import { SweepingWords } from "../WorkingLine";

/**
 * A wait Lervo names, where it happens (ADE design patterns, "Waiting"): in place of the control
 * an action came from, such as "Stopping the session", where a view's content will appear, such
 * as "Opening the conversation". It names the activity without an ellipsis and carries the working
 * line's highlight, so every wait looks alike. It shows nothing until `motion.duration.wait`
 * passes, because most waits end sooner and a line that flashes for a few frames reads as a fault.
 * A new label crossfades with the old one in place, so the steps of one action read as one line,
 * and it starts in the frame the step changes: the words of a step that ended never dwell.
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
  className?: string | undefined;
}) {
  const [shown, setShown] = useState(false);
  // A wait whose place leaves has ended: its words, not shown yet, never show after what it waited
  // for (pli_1b46098c).
  const leaves = useContext(LayerLeaves);
  // The layer the wait stands in ends with the work, never after a dwell, whoever renders it
  // (pli_7a148077).
  const hold = useContext(HoldsWait);
  useEffect(() => hold?.(), [hold]);
  useEffect(() => {
    if (leaves) return;
    const timer = setTimeout(() => setShown(true), motion.waitMs);
    return () => clearTimeout(timer);
  }, [leaves]);
  return (
    <span className={[styles.waiting, props.className].filter(Boolean).join(" ")} role="status">
      <Presence as="span" contentKey={props.label} justify={props.justify} dwell={false}>
        {shown ? <SweepingWords>{props.label}</SweepingWords> : null}
      </Presence>
    </span>
  );
}
