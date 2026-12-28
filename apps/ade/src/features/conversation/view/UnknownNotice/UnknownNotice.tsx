import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import { Notice } from "../Notice/Notice";
import { unknownSeverity } from "../notice-sentences";
import styles from "../notice-details.module.css";
import { useToolLine } from "../ToolLinesProvider/ToolLinesProvider";

/**
 * A Lervo notice whose code the interface does not know, such as one a newer core sends: a plain
 * sentence, shown as a warning so an unknown problem is never quieter than a known one, which
 * opens to the code (ADE patterns, "Notifications and notices"). `sentence` is the core's own,
 * when it sent one. `base` says the notice came with the start of the work. `line` names it to
 * `ToolLinesProvider`, which keeps whether it is open.
 */
export function UnknownNotice(props: {
  line: string;
  code: string;
  sentence?: string | null;
  base?: boolean;
}) {
  const [opened, toggle] = useToolLine(props.line);
  return (
    <Notice
      severity={unknownSeverity}
      opens={{ opened, toggle }}
      details={
        // The code opens its space and fades in, and closes it as it fades out; one open in loaded
        // history shows at once (ADE motion, "Disclosure").
        <Presence enterOnMount={false}>
          {opened ? (
            <p className={styles.detail}>
              <FormattedMessage
                id="notice.unknown.code"
                values={{ code: <code className={styles.code}>{props.code}</code> }}
              />
            </p>
          ) : null}
        </Presence>
      }
    >
      {/* motion: Fixed parts */}
      {typeof props.sentence === "string" ? (
        props.sentence
      ) : props.base === true ? (
        <FormattedMessage id="notice.workspace_base.unknown" />
      ) : (
        <FormattedMessage id="notice.unknown" />
      )}
    </Notice>
  );
}
