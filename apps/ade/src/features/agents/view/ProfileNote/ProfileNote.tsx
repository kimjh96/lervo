import type { ReactNode } from "react";
import { Text } from "@lervo/ui";

import styles from "./ProfileNote.module.css";

/** A line under a section of an agent's profile that says what its controls do. */
export function ProfileNote(props: { children: ReactNode }) {
  return (
    <Text as="p" type="meta" tone="tertiary" className={styles.note}>
      {props.children}
    </Text>
  );
}
