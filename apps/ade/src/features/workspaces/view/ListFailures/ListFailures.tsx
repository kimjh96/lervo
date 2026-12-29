import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import { useWorkspaceStore } from "../../model/store";
import styles from "./ListFailures.module.css";

/** A failed reload, or a refused rename or pin, as one line. */
export function ListFailures() {
  const listFailure = useWorkspaceStore((store) => store.listFailure);
  const changeFailure = useWorkspaceStore((store) => store.changeFailure);
  return (
    <>
      <Presence dwell={false} className={styles.failure}>
        {listFailure === null ? null : (
          <InlineAlert size="caption">
            <FormattedMessage id="workspaces.unavailable" values={{ code: listFailure }} />
          </InlineAlert>
        )}
      </Presence>
      <Presence dwell={false} className={styles.failure}>
        {changeFailure === null ? null : (
          <InlineAlert size="caption">
            <FormattedMessage id="workspaces.changeFailed" values={{ code: changeFailure }} />
          </InlineAlert>
        )}
      </Presence>
    </>
  );
}
