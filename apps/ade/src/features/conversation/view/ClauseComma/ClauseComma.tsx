import { useIntl } from "react-intl";
import { Text } from "@lervo/ui";

import styles from "../status-sentence.module.css";

/** A separator between clauses: at rest the one before a clause, while places move the one after. */
export function ClauseComma(props: { show: boolean; after?: boolean; hidden?: boolean }) {
  const intl = useIntl();
  if (!props.show) return null;
  return (
    // motion: Separators
    <span
      data-comma={props.after === true ? undefined : ""}
      data-after={props.after === true ? "" : undefined}
      className={styles.comma}
      style={props.hidden === true ? { opacity: 0 } : undefined}
    >
      <Text tone="tertiary">{intl.formatMessage({ id: "conversation.status.comma" })}</Text>
    </span>
  );
}
