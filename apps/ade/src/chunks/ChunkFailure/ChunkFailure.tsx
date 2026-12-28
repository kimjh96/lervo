import { useState } from "react";
import { FormattedMessage } from "react-intl";
import { InlineAlert, TextButton } from "@lervo/ui";

import { useApplication } from "../../ports";
import styles from "./ChunkFailure.module.css";

/** The code a restart shows when the window kept running. */
const RESTART_FAILED = "app_restart_failed";

/**
 * Where a view loaded as its own chunk opens, why it could not load, by its code, and "Restart".
 * Its messages are the start screen's, since the view's own did not load. In headless WebKit, a
 * module whose fetch failed failed again without a request when imported again in the same page
 * (pli_6e6faee6). In the real window, Restart started a new process from the bundle on disk,
 * which showed the view (pli_6500794a); a reload and a second import there were not measured. A
 * new process is the one load that does not depend on what the old one kept: restarting
 * relaunches the window, while the session host and its agents keep running and unsent text stays
 * in `Drafts`. The relaunch ends this process, so an answer means the window kept running, which
 * the line then says with its code.
 */
export function ChunkFailure(props: {
  code: string;
  size: "meta" | "caption";
  /** `content` stands in the main area's content column, where the view would; `inline` stands in
   * the line its owner places it in. */
  place: "content" | "inline";
}) {
  const application = useApplication();
  const [restartFailed, setRestartFailed] = useState(false);
  const restart = () => {
    setRestartFailed(false);
    void application
      .restart({ restartHost: false })
      .catch(() => undefined)
      .then(() => setRestartFailed(true));
  };
  return (
    <div className={styles.line} data-place={props.place}>
      <InlineAlert size={props.size}>
        {restartFailed ? (
          <FormattedMessage id="chunk.restartFailed" values={{ code: RESTART_FAILED }} />
        ) : (
          <FormattedMessage id="chunk.failed" values={{ code: props.code }} />
        )}
      </InlineAlert>
      {/* motion: Fixed parts */}
      <TextButton tone="link" onClick={restart}>
        <FormattedMessage id="chunk.restart" />
      </TextButton>
    </div>
  );
}
