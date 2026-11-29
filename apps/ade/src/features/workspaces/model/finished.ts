import { useEffect, useRef } from "react";

import {
  type ApplicationCommands,
  type ListCache,
  RequestFailure,
  type SessionHost,
} from "../../../ports";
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

/** How long a close waits before trying again while the stopped sessions' processes leave. */
const RETRY_MS = 10_000;
/** The most closes of one sub-conversation the interface tries while its processes leave. */
const ATTEMPTS = 3;

/** Whether a refused close may succeed later: a process still leaves the worktree. */
function leaving(failure: unknown): boolean {
  return failure instanceof RequestFailure && failure.parameters.coreCode === "workspace_in_use";
}

/**
 * Closes each finished sub-conversation, as the person would from its header, so finished work
 * never piles up under its parent. A close refused while the stopped sessions' processes still
 * leave is tried again a little later; one refused for another reason, such as uncommitted
 * changes, is not tried again while the interface runs, and the conversation stays for the person.
 */
export function useClosesFinishedSubConversations(ports: {
  host: SessionHost;
  commands: ApplicationCommands;
  lists: ListCache;
}): void {
  const tried = useRef(new Map<string, number>());
  const finished = useWorkspaceStore((store) =>
    finishedSubConversations(store.workspaces, store.statuses, store.selected)
      .map((workspace) => workspace.workspaceId)
      .join(","),
  );
  useEffect(() => {
    const close = (workspaceId: string) => {
      const attempts = (tried.current.get(workspaceId) ?? 0) + 1;
      tried.current.set(workspaceId, attempts);
      void retireWorkspace({ ...ports, workspaceId }).catch((failure: unknown) => {
        if (leaving(failure) && attempts < ATTEMPTS) setTimeout(() => close(workspaceId), RETRY_MS);
      });
    };
    for (const workspaceId of finished === "" ? [] : finished.split(","))
      if (!tried.current.has(workspaceId)) close(workspaceId);
  }, [finished, ports]);
}
