import { useMemo } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { FailureLine, Presence } from "@lervo/ui";

import { useDrafts, useProjectMemory } from "../../../../ports";
import { useCurrentProject } from "../../../projects";
import { storedFailures } from "../../model/failed-starts";
import { openFailedStart } from "../../model/open-failed-start";
import { useStartStore } from "../../model/store";
import styles from "./FailedStarts.module.css";

/**
 * The newest start that failed while the person looked at another view, with its code, and how many
 * more there are. Pressing it opens the start card with all the start held (ADE design patterns).
 */
export function FailedStarts() {
  const intl = useIntl();
  const drafts = useDrafts();
  const memory = useProjectMemory();
  const stored = useMemo(() => storedFailures(drafts), [drafts]);
  const [newest, ...others] = useStartStore((store) => store.failures) ?? stored;
  const project = useCurrentProject();
  const count = others.length;
  return (
    <div role="status">
      {/* motion: Coming and going */}
      <Presence
        dwell={false}
        enterOnMount={false}
        {...(newest === undefined ? {} : { contentKey: `${newest.id}/${count}` })}
      >
        {newest === undefined ? null : (
          <div className={styles.space}>
            <FailureLine
              onClick={() => openFailedStart({ drafts, memory }, newest.id)}
              more={
                count === 0
                  ? undefined
                  : {
                      text: intl.formatMessage({ id: "start.failedAway.more" }, { count }),
                      label: intl.formatMessage({ id: "start.failedAway.moreLabel" }, { count }),
                    }
              }
            >
              {/* motion: Changing in place */}
              {newest.repositoryName === "" || newest.draft.repository === project?.projectId ? (
                <FormattedMessage id="start.failedAway" values={{ code: newest.failure.code }} />
              ) : (
                <FormattedMessage
                  id="start.failedAway.elsewhere"
                  values={{ code: newest.failure.code, project: newest.repositoryName }}
                />
              )}
            </FailureLine>
          </div>
        )}
      </Presence>
    </div>
  );
}
