import { useEffect, useMemo } from "react";
import { Presence, ViewPresence } from "@lervo/ui";

import { FooterNotices, preloadFooterNotices } from "../../features/connection";
import { preloadConversation } from "../../features/conversation";
import {
  AgentList,
  AgentSheets,
  preloadAgentProfile,
  preloadAgentSheets,
  preloadHireMenu,
  preloadParticipantsMenu,
  WorkingMarks,
  teamShown,
  useAgentStore,
} from "../../features/agents";
import {
  AddProjectSheet,
  preloadProjectSheet,
  ProjectSwitcher,
  useCurrentProject,
} from "../../features/projects";
import {
  FailedStarts,
  preloadAddedHooksNotice,
  preloadFailedStarts,
  preloadFirstRunWelcome,
  preloadRemovalNotes,
  showsNewWork,
  useFirstRun,
  useSurface,
} from "../../features/start";
import { preloadWorkspaceHeader } from "../../features/workspace-header";
import {
  useClosesFinishedSubConversations,
  agentsARestartStops,
  useWorkspaceStore,
  WorkspaceList,
} from "../../features/workspaces";
import { useApplicationCommands, useListCache, useSessionHost } from "../../ports";
import styles from "./Frame.module.css";
import { FrameBox } from "../FrameBox";
import { MainArea } from "../MainArea";
import { MainColumn } from "../MainColumn";
import { Sidebar } from "../Sidebar";
import { SidebarLists } from "../SidebarLists";
import { TitleBar } from "../TitleBar";
import { WaitingView } from "../WaitingView";
import { useListHold } from "./list-hold";

/**
 * The window (approved mockups "1" and "2a/2b"): the workspace list beside the main area, which
 * shows what `useSurface` decides. It only wires views to the surface.
 */
/** Sub-conversations whose work is done close on their own (ADR-0666). */
function useClosesFinished() {
  const host = useSessionHost();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const ports = useMemo(() => ({ host, commands, lists }), [host, commands, lists]);
  useClosesFinishedSubConversations(ports);
}

export function Frame() {
  const surface = useSurface();
  const project = useCurrentProject();
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  const stops = useWorkspaceStore((store) => agentsARestartStops(store.workspaces, store));
  // The conversations' heading arrives with the agents above it, in the same frame, so the rows
  // below slide once (ADE motion, "Space"). An older core answers no agent command: the sidebar
  // then lists conversations alone.
  const projectId = project?.projectId ?? null;
  const agentsShown = useAgentStore((store) => teamShown(store, advertised, projectId));
  // With no project yet there is nothing to list, so the sidebar folds away and the first run
  // takes the window; adding a project opens it like a disclosure (ADE motion, "Space").
  const folded = useFirstRun().folded;
  const lists = useListHold(folded);
  useClosesFinished();
  // The sidebar footer's notices, the workspace's chunks, its conversation and header, the sheets, the
  // hire and participants menus, and the start screen's welcome, removal notes, failed starts, and added project's
  // notice load once the start screen has painted.
  useEffect(() => {
    const timer = setTimeout(() => {
      preloadFooterNotices();
      preloadConversation();
      preloadWorkspaceHeader();
      preloadAgentProfile();
      preloadAgentSheets();
      preloadHireMenu();
      preloadParticipantsMenu();
      preloadProjectSheet();
      preloadFirstRunWelcome();
      preloadRemovalNotes();
      preloadFailedStarts();
      preloadAddedHooksNotice();
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <FrameBox>
      <Sidebar folded={folded} empty={!lists.shown}>
        {/* The macOS window controls sit over this strip, which also moves the window. */}
        <TitleBar />
        <SidebarLists shown={lists.shown} waiting={lists.waiting}>
          {/* The switcher row comes with the first project and goes with the last, as the
              sidebar's other rows do. */}
          <Presence>{project === null ? null : <ProjectSwitcher />}</Presence>
          <WorkspaceList
            projectId={projectId}
            newWorkShown={showsNewWork(surface)}
            underNewWork={<FailedStarts />}
            beforeRows={<AgentList projectId={projectId} />}
            rowSigns={(workspace, folded) => <WorkingMarks workspace={workspace} folded={folded} />}
            conversationsHeading={agentsShown}
          />
        </SidebarLists>
        {/* The notices sit under the list, which scrolls above them and never behind them. */}
        <div className={styles.footer}>
          <FooterNotices knowledgeEmpty={project?.knowledgeEmptyHost === true} stops={stops} />
        </div>
      </Sidebar>
      <MainColumn>
        <ViewPresence view={surface.key} firstArrives waiting={<WaitingView />}>
          <MainArea surface={surface} />
        </ViewPresence>
      </MainColumn>
      <AddProjectSheet />
      <AgentSheets />
    </FrameBox>
  );
}
