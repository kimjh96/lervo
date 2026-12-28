import { useEffect, useRef } from "react";

import {
  type ApplicationCommands,
  failureCode,
  type ListCache,
  RequestFailure,
  type SessionHost,
} from "../../../ports";
import { finishedSubConversations } from "./decisions";
import { retireWorkspace } from "./removal-on-demand";
import { useWorkspaceStore } from "./store";
import type { Workspace } from "./types";
import { forgetUnclosed, noteUnclosed } from "./unclosed";

/** How long a close waits before trying again while the stopped sessions' processes leave. */
const RETRY_MS = 10_000;
/** The most closes of one sub-conversation the interface tries while its processes leave. */
const ATTEMPTS = 3;

/** Whether a refused close may succeed later: a process still leaves the worktree. */
function leaving(failure: unknown): boolean {
  return failure instanceof RequestFailure && failure.parameters.coreCode === "workspace_in_use";
}

/** Whether the core refused the close itself, and so lists for the person why it stays open. */
function refused(failure: unknown): boolean {
  return failure instanceof RequestFailure && failure.parameters.coreCode !== undefined;
}

/** One ending of a conversation's work: when work comes in and ends again, it is another one. */
export function endingOf(workspace: Pick<Workspace, "workspaceId" | "doneAt">): string {
  return `${workspace.workspaceId} ${workspace.doneAt ?? ""}`;
}

/**
 * Closes each finished sub-conversation, so finished work never piles up under its parent. The core
 * checks that its work has ended and that nothing is lost. A close refused while the stopped
 * sessions' processes still leave is tried again a little later; one that failed for another reason
 * is tried again when its work ends again or the interface starts. Why it stays is on the person's
 * list when the core refused it, and under the start card otherwise (`unclosed.ts`). One that is
 * no longer finished when its close begins, because the person opened it or it works again, is
 * left alone and closes once it is finished again.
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
      const [workspaceId, doneAt] = ending.split(" ") as [string, string];
      forgetUnclosed(workspaceId);
      retireWorkspace({ ...ports, workspaceId, finished: doneAt }).then(
        (outcome) => {
          if (outcome === "left") tried.current.delete(ending);
        },
        (failure: unknown) => {
          if (leaving(failure) && attempts < ATTEMPTS) setTimeout(() => close(ending), RETRY_MS);
          else if (!refused(failure))
            noteUnclosed({ workspaceId, doneAt, code: failureCode(failure) });
        },
      );
    };
    for (const ending of finished === "" ? [] : finished.split(","))
      if (!tried.current.has(ending)) close(ending);
  }, [finished, ports]);
}
