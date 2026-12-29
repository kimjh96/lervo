import { FormattedMessage } from "react-intl";

import styles from "../tool-lines.module.css";

export function OmittedLines({ count }: { count: number }) {
  return (
    <div className={styles.omitted}>
      <FormattedMessage id="conversation.tool.omitted" values={{ count }} />
    </div>
  );
}
