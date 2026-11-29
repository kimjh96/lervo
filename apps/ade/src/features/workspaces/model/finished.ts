import { useEffect, useRef } from "react";

import { type ApplicationCommands, type ListCache, type SessionHost } from "../../../ports";
import { sessionsOf, visibleStatus } from "./decisions";
import { retireWorkspace } from "./retire";
import { useWorkspaceStore } from "./store";
import type { Workspace } from "./types";

/**
 * The sub-conversations ready to close (ADR-0666): their lead declared the work done, none of
 * their sessions works or waits on the person, and the person is not reading them.
 */
export function finishedSubConversations(
  workspaces: readonly Workspace[],
  statuses: Readonly<Record<string, Parameters<typeof visibleStatus>[0]>>,
  selected: string | null,
): Workspace[] {
  return workspaces.filter(
    (workspace) =>
      workspace.parentWorkspaceId !== undefined &&
      workspace.doneAt !== undefined &&
      workspace.workspaceId !== selected &&
      sessionsOf(workspace).every((session) => visibleStatus(statuses[session.sessionId]) === null),
  );
}

/**
 * Closes each finished sub-conversation once, as the person would from its header, so finished
 * work never piles up under its parent. A close the core refuses, such as for uncommitted changes,
 * is not tried again while the interface runs; the conversation stays for the person.
 */
export function useClosesFinishedSubConversations(ports: {
  host: SessionHost;
  commands: ApplicationCommands;
  lists: ListCache;
}): void {
  const tried = useRef(new Set<string>());
  const finished = useWorkspaceStore((store) =>
    finishedSubConversations(store.workspaces, store.statuses, store.selected)
      .map((workspace) => workspace.workspaceId)
      .join(","),
  );
  useEffect(() => {
    for (const workspaceId of finished === "" ? [] : finished.split(",")) {
      if (tried.current.has(workspaceId)) continue;
      tried.current.add(workspaceId);
      void retireWorkspace({ ...ports, workspaceId }).catch(() => undefined);
    }
  }, [finished, ports]);
}
