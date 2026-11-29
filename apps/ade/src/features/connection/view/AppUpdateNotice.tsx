import { FormattedMessage } from "react-intl";

import { useApplication } from "../../../ports";
import { Presence } from "../../../ui/Presence";
import { restartApp } from "../model/app-update";
import { useConnectionStore } from "../model/store";
import { RestartOffer } from "./RestartOffer";

/**
 * Offers to restart into a newer Lervo that was installed under this window, under the connection
 * status. It says that working agents keep working, since the session host outlives the window.
 * Pressing Restart makes the offer leave at once; the window closes as the process exits, before a
 * wait could show, and the new window opens. A restart that leaves the window running says so.
 */
export function AppUpdateNotice() {
  const update = useConnectionStore((store) => store.appUpdate);
  const application = useApplication();
  return (
    <Presence align="end">
      {update.kind === "available" || update.kind === "failed" ? (
        <RestartOffer
          sentenceKey={update.kind}
          sentence={
            /* motion: Changing in place */
            update.kind === "failed" ? (
              <FormattedMessage id="connection.app.failed" values={{ code: update.code }} />
            ) : (
              <FormattedMessage
                id="connection.app.available"
                values={{ version: update.version }}
              />
            )
          }
          onRestart={() => void restartApp(application)}
        />
      ) : null}
    </Presence>
  );
}
