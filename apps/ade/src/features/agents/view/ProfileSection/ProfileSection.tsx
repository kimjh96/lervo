import type { ReactNode } from "react";
import { SectionHeading } from "@lervo/ui";

import styles from "./ProfileSection.module.css";

/** One section of an agent's profile, under its heading when it has one. */
export function ProfileSection(props: { label?: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      {/* motion: Fixed parts */}
      {props.label === undefined ? null : <SectionHeading label={props.label} />}
      {props.children}
    </section>
  );
}
