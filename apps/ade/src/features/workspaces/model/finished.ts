import { useEffect, useRef } from "react";

import { VIEW_UNAVAILABLE, viewChunk } from "../../../chunks";
import {
  type ApplicationCommands,
  type ListCache,
  RequestFailure,
  type SessionHost,
} from "../../../ports";
import { sessionsOf, visibleStatus } from "./decisions";
import { useWorkspaceStore } from "./store";
import type { Workspace } from "./types";

/** What removes a conversation loads with the first one to close; the start screen shows none. */
const retiring = viewChunk(() => import("./retire").then((module) => module.retireWorkspace));

/**
 * The sub-conversations ready to close (ADR-0700): all their work has ended, none of their sessions
 * works or waits on the person, and the person is not reading them.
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

/** One ending of a conversation's work: when work comes in and ends again, it is another one. */
export function endingOf(workspace: Pick<Workspace, "workspaceId" | "doneAt">): string {
  return `${workspace.workspaceId} ${workspace.doneAt ?? ""}`;
}

/**
 * Closes each finished sub-conversation, so finished work never piles up under its parent. The core
 * checks that its work has ended and that nothing is lost. A close refused while the stopped
 * sessions' processes still leave is tried again a little later; one refused for another reason is
 * tried again when its work ends again or the interface starts, and the person's list says why it
 * stays. When the part that closes it could not load, the console names the code, and the next start
 * of the interface tries again.
 */
export function useClosesFinishedSubConversations(ports: {
  host: SessionHost;
  commands: ApplicationCommands;
  lists: ListCache;
}): void {
  const tried = useRef(new Map<string, number>());
  const finished = useWorkspaceStore((store) =>
    finishedSubConversations(store.workspaces, store.statuses, store.selected)
      .map(endingOf)
      .join(","),
  );
  useEffect(() => {
    const close = (ending: string) => {
      const attempts = (tried.current.get(ending) ?? 0) + 1;
      tried.current.set(ending, attempts);
      const workspaceId = ending.split(" ")[0]!;
      void retiring
        .load()
        .then((retire) => {
          if (retire === null) {
            console.warn("finished_conversation_not_closed", VIEW_UNAVAILABLE, workspaceId);
            return;
          }
          return retire({ ...ports, workspaceId, finished: true });
        })
        .catch((failure: unknown) => {
          if (leaving(failure) && attempts < ATTEMPTS) setTimeout(() => close(ending), RETRY_MS);
        });
    };
    for (const ending of finished === "" ? [] : finished.split(","))
      if (!tried.current.has(ending)) close(ending);
  }, [finished, ports]);
}
