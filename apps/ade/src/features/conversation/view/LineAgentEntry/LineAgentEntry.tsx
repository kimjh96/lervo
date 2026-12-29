import { type ReactNode, useState } from "react";
import { useItemSpace } from "@lervo/ui";

import styles from "./LineAgentEntry.module.css";

/** An entry's place in the list, which opens as it arrives and closes as it leaves. */
export function LineAgentEntry(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  // Whether it arrived is read once, when it mounts: the entries already shown stay still.
  const [arrived] = useState(props.arrived);
  const space = useItemSpace<HTMLDivElement>(arrived, props.leaving);
  return (
    <div ref={space} className={styles.entryRow} aria-hidden={props.leaving ? true : undefined}>
      {props.children}
    </div>
  );
}
