import type { CSSProperties } from "react";

import { ParticipantMarks } from "../../agents";
import { PaneHeader } from "../../../ui/PaneHeader";
import { Presence } from "../../../ui/Presence";
import { useWorkspaceStore } from "../../workspaces";
import { ConversationTitle } from "./ConversationTitle";
import { WorkspaceControls } from "./WorkspaceControls";
import styles from "./WorkspaceHeader.module.css";

/**
 * The workspace's title (approved mockup "2a"), which the owner renames in place, and no branch,
 * since each agent in the conversation works on its own. The workspace list and the working line show the live status, so the header does
 * not repeat it. Its other control removes the workspace, when the core answers `workspace.retire`.
 * While the core creates the workspace of work just sent, it is that work's header: the
 * instruction's first line and the repository, which gives way to the controls in the same place
 * once the workspace exists.
 */
export function WorkspaceHeader(props: {
  workspaceId: string | null;
  /** The work being started, while its workspace does not exist yet or continues it. */
  starting: { title: string; repositoryName: string; participantCount: number } | null;
}) {
  const workspace = useWorkspaceStore((store) =>
    store.workspaces.find((item) => item.workspaceId === props.workspaceId),
  );
  const retirable = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("workspace.retire") === true,
  );
  const title =
    workspace === undefined ? props.starting?.title : <ConversationTitle workspace={workspace} />;
  if (title === undefined) return null;
  // The repository and, once the workspace exists, its controls share the header's end: one gives
  // way to the other in place, and the place keeps the controls' width from the start, the marks
  // of the agents the start card chose included, so the title never moves or shortens when the
  // workspace arrives (Orin, 2026-12-06).
  const marks = workspace?.participants?.length ?? props.starting?.participantCount ?? 0;
  return (
    <PaneHeader title={title}>
      <span
        className={styles.end}
        data-marks={marks === 0 ? undefined : ""}
        style={{ "--marks": marks } as CSSProperties}
      >
        <Presence
          as="span"
          justify="end"
          contentKey={workspace === undefined ? "repository" : "controls"}
        >
          {workspace === undefined ? (
            props.starting === null ? null : (
              <span className={styles.repository} data-tauri-drag-region>
                {props.starting.repositoryName}
              </span>
            )
          ) : (
            <span className={styles.controls}>
              <ParticipantMarks participants={workspace.participants} />
              <WorkspaceControls
                key={workspace.workspaceId}
                workspaceId={workspace.workspaceId}
                retirable={retirable}
              />
            </span>
          )}
        </Presence>
      </span>
    </PaneHeader>
  );
}
