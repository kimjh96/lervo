import { useIntl } from "react-intl";
import { Presence, Waiting } from "@lervo/ui";

import styles from "./ListsWait.module.css";

/**
 * The wait for the first lists, where they and their failure appear: while the sidebar holds its
 * rows back, it names what it waits for instead of showing nothing (ADE design patterns,
 * "Waiting"). A core busy with other work can take this long. The line lies over the place, so the
 * rows appear where they rest as it fades out.
 */
export function ListsWait(props: { waiting: boolean }) {
  const intl = useIntl();
  return (
    <Presence held dwell={false} className={styles.wait}>
      {props.waiting ? <Waiting label={intl.formatMessage({ id: "workspaces.opening" })} /> : null}
    </Presence>
  );
}
