import { MAXIMUM_OWNER_TITLE_CHARACTERS } from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { useIntl } from "react-intl";
import { ListRow, NameField, PinIcon, Presence, StatusDot } from "@lervo/ui";

import { useApplicationCommands, useListCache, useMenus } from "../../../../ports";
import { changesConversations, renameConversation } from "../../model/changes";
import { workspaceStatus } from "../../model/decisions";
import { useWorkspaceStore } from "../../model/store";
import type { Workspace } from "../../model/types";
import { showConversationMenu } from "./conversation-menu";
import { statusMessages } from "../messages";
import { Fold, useFoldKeys } from "../Fold/Fold";
import styles from "./WorkspaceRow.module.css";

/** The signs another feature puts at the end of a conversation's row. */
/** A row's signs, with the sub-conversations its fold hides, whose work the row still shows. */
export type RowSigns = (workspace: Workspace, folded: readonly Workspace[]) => ReactNode;

/** A conversation's row, or its title's field while the person renames it in place. */
export function WorkspaceRow(props: {
  workspace: Workspace;
  /** Whether the row is a sub-conversation under its parent, which reads quieter (ADR-0666). */
  sub: boolean;
  /** The row's own sub-conversations, which a fold hides or shows. */
  subs: readonly Workspace[];
  signs?: RowSigns;
}) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const menus = useMenus();
  const { workspace } = props;
  const status = useWorkspaceStore((store) => workspaceStatus(workspace, store.statuses));
  const folded = useWorkspaceStore((store) => store.folded.has(workspace.workspaceId));
  const foldKeys = useFoldKeys(workspace.workspaceId, folded);
  // A folded parent shows what needs the person among its sub-conversations, and keeps showing who
  // works in it and under it, so folding never makes it look idle (owner, 2026-12-02).
  const subNeedsYou = useWorkspaceStore(
    (store) =>
      folded && props.subs.some((sub) => workspaceStatus(sub, store.statuses) === "needsYou"),
  );
  const current = useWorkspaceStore((store) => store.selected === workspace.workspaceId);
  const renaming = useWorkspaceStore((store) => store.renaming === workspace.workspaceId);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const select = useWorkspaceStore((store) => store.select);
  const title = workspace.title ?? workspace.branch;
  const changes = changesConversations(advertised);
  // motion: Renaming in place
  if (renaming)
    return (
      <div className={styles.renaming}>
        <NameField
          name={title}
          label={intl.formatMessage({ id: "workspaces.rename.label" })}
          className={styles.input}
          maxLength={MAXIMUM_OWNER_TITLE_CHARACTERS}
          onDone={(renamed) => {
            useWorkspaceStore.setState({ renaming: null });
            if (renamed !== null)
              void renameConversation({ commands, lists }, workspace.workspaceId, renamed);
          }}
        />
      </div>
    );
  return (
    <ListRow
      current={current}
      onClick={() => select(workspace.workspaceId)}
      onContextMenu={(event) => {
        if (!changes.renames && !changes.pins) return;
        event.preventDefault();
        showConversationMenu({ intl, menus, commands, lists, changes }, workspace);
      }}
      quiet={props.sub && !current}
      {...(props.subs.length > 0
        ? {
            expanded: !folded,
            onKeyDown: foldKeys,
          }
        : {})}
      // The working agents' marks show the work; the title stays as readable as any other.
      label={title}
      trailing={
        <span className={styles.signs}>
          {/* The marks keep their own place directly in the signs' flex group. Inside another
              place's block layer they sat on a line box, which WebKit made 19.2 px against the
              label's 18.9 px, so a working row grew (owner, 2026-12-02; ADE craft rules, 23). */}
          {props.signs?.(workspace, folded ? props.subs : [])}
          <Presence dwell={false} as="span" className={styles.sign}>
            {workspace.pinnedAt === undefined ? null : (
              <span role="img" aria-label={intl.formatMessage({ id: "workspaces.pinned" })}>
                <PinIcon size="sm" />
              </span>
            )}
          </Presence>
          <Presence as="span">
            {status === "needsYou" || subNeedsYou ? (
              <StatusDot label={intl.formatMessage(statusMessages.needsYou)} />
            ) : null}
          </Presence>
          <Presence as="span">
            {props.subs.length === 0 ? null : (
              <Fold workspaceId={workspace.workspaceId} folded={folded} />
            )}
          </Presence>
        </span>
      }
    />
  );
}
