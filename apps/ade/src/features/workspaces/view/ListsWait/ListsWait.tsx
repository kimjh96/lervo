import { useIntl } from "react-intl";
import { Presence, Waiting } from "@lervo/ui";

import { awaitsFirstLists } from "../../model/decisions";
import { useWorkspaceStore } from "../../model/store";
import styles from "./ListsWait.module.css";

/**
 * The wait for the first lists, where they and their failure appear: until the core answers, or
 * the lists kept from the last launch stand in, the sidebar names what it waits for instead of
 * showing nothing (ADE design patterns, "Waiting"). A core busy with other work can take this
 * long.
 */
export function ListsWait(props: { connected: boolean }) {
  const intl = useIntl();
  const waiting = useWorkspaceStore((store) => awaitsFirstLists(store, props.connected));
  return (
    <Presence dwell={false} className={styles.wait}>
      {waiting ? <Waiting label={intl.formatMessage({ id: "workspaces.opening" })} /> : null}
    </Presence>
  );
}
