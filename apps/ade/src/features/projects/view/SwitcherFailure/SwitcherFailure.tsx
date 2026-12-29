import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure, type ChunkState, VIEW_UNAVAILABLE } from "../../../../chunks";
import { useAddStore } from "../../model/add";
import { useProjectStore } from "../../model/store";
import type * as Surface from "../surface";
import styles from "./SwitcherFailure.module.css";

/**
 * The switcher's one failure line: a project change that failed, the list's module that could not
 * load, or an add the switcher started, while no sheet shows its own. A module that could not load,
 * the add's sheet's included, offers Restart, since in headless WebKit a module that could not load
 * failed again in the same page.
 */
export function SwitcherFailure(props: { surface: ChunkState<typeof Surface> }) {
  const failure = useProjectStore((store) => store.failure);
  const sheet = useProjectStore((store) => store.sheet);
  const addFailure = useAddStore((store) => store.failure);
  const { surface } = props;
  return (
    <Presence dwell={false} className={styles.failure}>
      {failure !== null ? (
        <InlineAlert size="caption">
          <FormattedMessage id="projects.failed" values={{ code: failure }} />
        </InlineAlert>
      ) : surface.kind === "failed" ? (
        <ChunkFailure code={surface.code} size="caption" place="inline" />
      ) : sheet === null && addFailure === VIEW_UNAVAILABLE ? (
        <ChunkFailure code={addFailure} size="caption" place="inline" />
      ) : sheet === null && addFailure !== null ? (
        <InlineAlert size="caption">
          <FormattedMessage id="projects.addFailed" values={{ code: addFailure }} />
        </InlineAlert>
      ) : null}
    </Presence>
  );
}
