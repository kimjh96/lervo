import { FormattedMessage } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import styles from "./UnknownNotice.module.css";
import { useToolLine } from "./ToolLinesProvider";

/**
 * A Lervo notice whose code the interface does not know, such as one a newer core sends: a plain
 * sentence, which opens to the code (ADE patterns, "Notifications and notices"). `base` says the
 * notice came with the start of the work. `line` names it to `ToolLinesProvider`, which keeps
 * whether it is open.
 */
export function UnknownNotice(props: { line: string; code: string; base?: boolean }) {
  const [opened, toggle] = useToolLine(props.line);
  return (
    <div className={styles.unknown}>
      <button type="button" className={styles.line} aria-expanded={opened} onClick={toggle}>
        <span className={styles.caret} data-open={opened ? "true" : undefined} aria-hidden="true">
          <ChevronDownIcon size="sm" />
        </span>
        <span className={styles.source}>
          <FormattedMessage id="app.name" />
        </span>
        <span>
          {/* motion: Fixed parts */}
          {props.base === true ? (
            <FormattedMessage id="notice.workspace_base.unknown" />
          ) : (
            <FormattedMessage id="notice.unknown" />
          )}
        </span>
      </button>
      {/* The code opens its space and fades in, and closes it as it fades out; one open in loaded
          history shows at once (ADE motion, "Disclosure"). */}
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
    </div>
  );
}
