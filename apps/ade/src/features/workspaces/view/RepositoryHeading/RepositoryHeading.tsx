import type { ReactNode } from "react";
import { useItemSpace } from "@lervo/ui";

import styles from "./RepositoryHeading.module.css";

/** A repository's name, which arrives with its first row and leaves with its last. */
export function RepositoryHeading(props: {
  arrived: boolean;
  leaving: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLHeadingElement>(props.arrived, props.leaving);
  return (
    <h3 ref={space} className={styles.repository}>
      {props.children}
    </h3>
  );
}
