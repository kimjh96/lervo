import { workspaceTitle } from "@lervo/session-host-contract";

import { WorkspaceConversation } from "../../features/conversation";
import { AgentProfile } from "../../features/agents";
import { StartScreen, type Surface } from "../../features/start";
import { WorkspaceHeader } from "../../features/workspace-header";
import styles from "../titlebar.module.css";
import { MainView } from "../MainView/MainView";
import { ScrollingView } from "../ScrollingView/ScrollingView";

export function MainArea(props: { surface: Surface }) {
  const { surface } = props;
  if (surface.kind === "agent")
    return (
      <MainView background={surface.background}>
        <div className={styles.titlebar} data-tauri-drag-region />
        {/* A long profile scrolls under the title bar, which stays a drag region. */}
        <ScrollingView>
          <AgentProfile agentId={surface.agentId} />
        </ScrollingView>
      </MainView>
    );
  if (surface.kind === "start")
    return (
      <MainView background={surface.background}>
        <div className={styles.titlebar} data-tauri-drag-region />
        <StartScreen />
      </MainView>
    );
  // Work just sent and the workspace it creates are one view, so only what differs changes, in
  // place (ADE motion, "Starting work from the start screen").
  const workspace = surface.kind === "workspace" ? surface.workspace : null;
  const starting = surface.kind === "pending" ? surface.pending : surface.continuing;
  return (
    <MainView background={surface.background}>
      <WorkspaceHeader
        workspaceId={workspace?.workspaceId ?? null}
        starting={
          starting === null
            ? null
            : {
                title: workspaceTitle(starting.instruction),
                repositoryName: starting.repositoryName,
                participantCount: starting.participantCount,
              }
        }
      />
      {/* The ADE shows the native conversation only (ADR-0617). A workspace last opened in the
          provider's terminal reopens its session in the native conversation. */}
      <WorkspaceConversation
        workspaceId={workspace?.workspaceId ?? null}
        sessionId={workspace?.sessionId ?? null}
        firstMessage={starting?.instruction}
        firstImages={starting?.images}
        reopenNatively={workspace !== null && workspace.conversationMode !== "native"}
        baseNotice={starting?.baseNotice ?? null}
        hireFailure={starting?.hireFailure ?? null}
        coordinationFailure={starting?.coordinationFailure ?? null}
      />
    </MainView>
  );
}
