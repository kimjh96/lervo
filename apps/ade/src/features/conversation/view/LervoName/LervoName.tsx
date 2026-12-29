import { FormattedMessage } from "react-intl";

import styles from "../tool-lines.module.css";

/**
 * A Lervo command's name: "Lervo", in the column every tool's name takes, so its line reads as a
 * tool line and its sentence starts where every subject does (ADE design patterns, "One tool-line
 * shape").
 */
export function LervoName() {
  return (
    <span className={styles.name}>
      <FormattedMessage id="app.name" />
    </span>
  );
}
