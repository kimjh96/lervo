import type { ReactNode } from "react";
import { useItemSpace } from "@lervo/ui";

import styles from "./MovingRowPlace.module.css";

export function MovingRowPlace(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  const space = useItemSpace<HTMLDivElement>(props.arrived, props.leaving);
  return (
    <div
      ref={space}
      className={styles.movingRow}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </div>
  );
}
