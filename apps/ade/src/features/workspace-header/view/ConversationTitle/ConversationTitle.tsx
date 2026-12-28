import { MAXIMUM_OWNER_TITLE_CHARACTERS } from "@lervo/session-host-contract";
import { useMemo } from "react";
import { useIntl } from "react-intl";
import { ChevronRightIcon, EditableName, Presence, TextButton } from "@lervo/ui";

import { useApplicationCommands, useListCache } from "../../../../ports";
import {
  changesConversations,
  nearestListedAncestor,
  renameConversation,
  type Workspace,
  useWorkspaceStore,
} from "../../../workspaces";
import styles from "./ConversationTitle.module.css";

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

/**
 * A sub-conversation's parent, before its own title and quieter (ADR-0666): pressing it opens the
 * parent. Once the parent is closed, the nearest listed conversation above it shows instead, as
 * the sidebar nests it there. A top-level conversation, or one with nothing above it listed,
 * shows none.
 */
function ParentTitle(props: { workspace: Workspace }) {
  const workspaces = useWorkspaceStore((store) => store.workspaces);
  const parent = useMemo(
    () =>
      nearestListedAncestor(
        props.workspace,
        new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace])),
      ),
    [props.workspace, workspaces],
  );
  const select = useWorkspaceStore((store) => store.select);
  // It comes and goes in its own place, and a new parent crossfades in place, such as when the
  // parent closes and the nearest listed conversation above it shows instead (owner, 2026-11-29).
  return (
    <Presence as="span" contentKey={parent?.workspaceId ?? "none"}>
      {parent === undefined ? null : (
        <span className={styles.parentTrail}>
          <TextButton tone="quiet" shortens onClick={() => select(parent.workspaceId)}>
            {parent.title ?? parent.branch}
          </TextButton>
          <span className={styles.chevron}>
            <ChevronRightIcon size="sm" />
          </span>
        </span>
      )}
    </Presence>
  );
}

function OwnTitle(props: { workspace: Workspace }) {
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
