import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

import styles from "./WithCommit.module.css";

/** Words with the commit they name after them, in the mono face; the words alone without one. */
export function WithCommit(props: { commit: string | null; children: ReactNode }) {
  if (props.commit === null) return props.children;
  return (
    <FormattedMessage
      id="conversation.work.withCommit"
      values={{
        words: props.children,
        commit: <code className={styles.commit}>{props.commit}</code>,
      }}
    />
  );
}
