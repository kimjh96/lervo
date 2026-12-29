import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { motion } from "@lervo/design-tokens";
import { moveSpace, Presence, ViewPresence } from "@lervo/ui";

import { FooterNotices, preloadFooterNotices, useConnectionStore } from "../../features/connection";
import { preloadConversation } from "../../features/conversation";
import {
  AgentList,
  listSettled,
  AgentSheets,
  preloadAgentProfile,
  preloadAgentSheets,
  preloadHireMenu,
  WorkingMarks,
  managesAgents,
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
  turnsRunning,
  useWorkspaceStore,
  WorkspaceList,
} from "../../features/workspaces";
import { useApplicationCommands, useListCache, useSessionHost } from "../../ports";
import shared from "../titlebar.module.css";
import styles from "./Frame.module.css";
import { FrameBox } from "../FrameBox/FrameBox";
import { MainArea } from "../MainArea/MainArea";

/**
 * Moves the sidebar's space when it folds or opens after the first frame (ADE motion, "Space"): it
 * opens over enter and closes over leave on the fade easing, as a disclosure does. The width it
 * opens to is the one it last had, measured while it showed.
 */
function useSidebarFold(folded: boolean) {
  const element = useRef<HTMLElement>(null);
  const shownWidth = useRef(0);
  const wasFolded = useRef(folded);
  useLayoutEffect(() => {
    const sidebar = element.current;
    if (sidebar === null) return;
    if (!folded) shownWidth.current = sidebar.getBoundingClientRect().width;
    if (wasFolded.current === folded) return;
    wasFolded.current = folded;
    moveSpace(sidebar, {
      axis: "inline",
      from: folded ? shownWidth.current : 0,
      to: folded ? 0 : shownWidth.current,
      duration: folded ? motion.leaveMs : motion.enterMs,
      hold: false,
    });
  }, [folded]);
  return element;
}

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
  const connected = useConnectionStore((store) => store.state === "connected");
  // An older core answers no agent command: the sidebar then lists conversations alone.
  const agentsManaged = useWorkspaceStore((store) => managesAgents(store.advertisedCommands));
  const turns = useWorkspaceStore((store) => turnsRunning(store.workspaces, store.statuses));
  // The conversations' heading arrives with the agents above it, in the same frame, so the rows
  // below slide once (ADE motion, "Space").
  const agentsShown = useAgentStore(listSettled);
  // With no project yet there is nothing to list, so the sidebar folds away and the first run
  // takes the window; adding a project opens it like a disclosure (ADE motion, "Space").
  const folded = useFirstRun().folded;
  const sidebar = useSidebarFold(folded);
  useClosesFinished();
  // The sidebar footer's notices, the workspace's chunks, its conversation and header, the sheets, the
  // hire menu, and the start screen's welcome, removal notes, failed starts, and added project's
  // notice load once the start screen has painted.
  useEffect(() => {
    const timer = setTimeout(() => {
      preloadFooterNotices();
      preloadConversation();
      preloadWorkspaceHeader();
      preloadAgentProfile();
      preloadAgentSheets();
      preloadHireMenu();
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
      <nav ref={sidebar} className={styles.sidebar} data-folded={folded ? "" : undefined}>
        {/* The macOS window controls sit over this strip, which also moves the window. */}
        <div className={shared.titlebar} data-tauri-drag-region />
        {/* The switcher row comes with the first project and goes with the last, as the
            sidebar's other rows do. */}
        <Presence>{project === null ? null : <ProjectSwitcher />}</Presence>
        <WorkspaceList
          projectId={project?.projectId ?? null}
          connected={connected}
          newWorkShown={showsNewWork(surface)}
          underNewWork={<FailedStarts />}
          beforeRows={<AgentList projectId={project?.projectId ?? null} />}
          rowSigns={(workspace, folded) => <WorkingMarks workspace={workspace} folded={folded} />}
          conversationsHeading={agentsManaged && agentsShown}
        />
        {/* The notices sit under the list, which scrolls above them and never behind them. */}
        <div className={styles.footer}>
          <FooterNotices knowledgeEmpty={project?.knowledgeEmptyHost === true} turns={turns} />
        </div>
      </nav>
      <main className={styles.content}>
        <ViewPresence view={surface.key}>
          <MainArea surface={surface} />
        </ViewPresence>
      </main>
      <AddProjectSheet />
      <AgentSheets />
    </FrameBox>
  );
}
