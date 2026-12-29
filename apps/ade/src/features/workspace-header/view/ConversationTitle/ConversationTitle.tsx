import type { Workspace } from "../../../workspaces";
import styles from "./ConversationTitle.module.css";
import { ParentTitle } from "../ParentTitle/ParentTitle";
import { OwnTitle } from "../OwnTitle/OwnTitle";

/**
 * The conversation's title in its header, renamed in place (ADE craft rules, 12): pressing it
 * turns it into a field of the same type; Return or leaving the field renames, and Escape keeps the
 * title. A core that does not rename conversations shows the title as text.
 */
export function ConversationTitle(props: { workspace: Workspace }) {
  return (
    <span className={styles.trail}>
      <ParentTitle workspace={props.workspace} />
      <OwnTitle workspace={props.workspace} />
    </span>
  );
}
