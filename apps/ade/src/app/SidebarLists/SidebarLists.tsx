import type { ReactNode } from "react";

import { ListsWait } from "../../features/workspaces";
import { ArrivingGroup } from "../ArrivingGroup";
import styles from "./SidebarLists.module.css";

/**
 * The sidebar's rows, which appear together where they rest once their hold is over (`useListHold`),
 * and the line that names the wait until then.
 */
export function SidebarLists(props: { shown: boolean; waiting: boolean; children: ReactNode }) {
  return (
    <div className={styles.lists}>
      {/* motion: Launch */}
      {props.shown ? <ArrivingGroup>{props.children}</ArrivingGroup> : null}
      <ListsWait waiting={props.waiting} />
    </div>
  );
}
