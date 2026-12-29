import { MAXIMUM_OWNER_TITLE_CHARACTERS } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { EditableName } from "@lervo/ui";

import { useApplicationCommands, useListCache } from "../../../../ports";
import {
  changesConversations,
  renameConversation,
  type Workspace,
  useWorkspaceStore,
} from "../../../workspaces";
import styles from "./OwnTitle.module.css";

export function OwnTitle(props: { workspace: Workspace }) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const renames = useWorkspaceStore(
    (store) => changesConversations(store.advertisedCommands).renames,
  );
  const { workspace } = props;
  const title = workspace.title ?? workspace.branch;
  if (!renames) return <span className={styles.text}>{title}</span>;
  return (
    <EditableName
      name={title}
      label={intl.formatMessage({ id: "workspaces.rename.label" })}
      action={intl.formatMessage({ id: "workspaces.rename" })}
      maxLength={MAXIMUM_OWNER_TITLE_CHARACTERS}
      onRename={(renamed) =>
        void renameConversation({ commands, lists }, workspace.workspaceId, renamed)
      }
    />
  );
}
