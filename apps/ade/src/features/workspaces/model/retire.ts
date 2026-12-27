import {
  type ApplicationCommands,
  type ListCache,
  RequestFailure,
  type SessionHost,
} from "../../../ports";

import { reloadWorkspaces } from "./controller";
import { useKeptChanges } from "./kept-changes";
import { noteLeftFolders } from "./left-folders";
import { readLeftFolders } from "./unread-folders";
import { useWorkspaceStore } from "./store";

/** How long a stopped session may take to end: the session host's 8 s grace, with room. */
const STOP_WAIT_MS = 15_000;

/** Resolves when the session reports `ended`, or rejects with `session_stop_timeout`. */
function ended(host: SessionHost, sessionId: string): { done: Promise<void>; cancel: () => void } {
  let cancel = () => undefined as void;
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new RequestFailure("session_stop_timeout"));
    }, STOP_WAIT_MS);
    const unsubscribe = host.onMessage((message) => {
      if (message.kind !== "session.status" || message.sessionId !== sessionId) return;
      if (message.status !== "ended") return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
    cancel = () => {
      clearTimeout(timer);
      unsubscribe();
    };
  });
  return { done, cancel };
}

/** Stops one of the workspace's sessions and waits until it ends; one that does not run is done. */
async function stopSession(host: SessionHost, sessionId: string): Promise<void> {
  const status = useWorkspaceStore.getState().statuses[sessionId];
  if (status === undefined || status === "ended") return;
  const wait = ended(host, sessionId);
  try {
    await host.post({ kind: "session.stop", sessionId });
  } catch (failure) {
    wait.cancel();
    if (failure instanceof RequestFailure && failure.code === "session_not_found") return;
    throw failure;
  }
  await wait.done;
}

/** Codes of a core that did not answer, which may still have done what it was asked. */
const UNANSWERED = new Set(["application_timeout", "application_unavailable"]);

/** Refusals that come after a folder went, whose answer names none of the folders it left. */
const AFTER_REMOVING = new Set(["workspace_partly_removed", "work_not_handed_on"]);

/** Whether a failed removal may have left folders that its failure cannot name (ADR-0884). */
function mayHaveLeft(failure: unknown): boolean {
  return (
    failure instanceof RequestFailure &&
    (UNANSWERED.has(failure.code) || AFTER_REMOVING.has(String(failure.parameters.coreCode)))
  );
}

/**
 * Asks the core to remove the workspace, and answers what it kept, or null when the core did not
 * answer in time but the workspace is gone from its list since, as a loaded core that finishes late
 * leaves it (pli_fb018db9). One that is still listed fails with the core's code.
 */
async function removed(input: {
  commands: ApplicationCommands;
  lists: ListCache;
  workspaceId: string;
  discardChanges?: boolean;
  finished?: boolean;
}) {
  try {
    return await input.commands.run("workspace.retire", {
      workspaceId: input.workspaceId,
      ...(input.discardChanges === true ? { discardChanges: true } : {}),
      ...(input.finished === true ? { finished: true } : {}),
    });
  } catch (failure) {
    if (!(failure instanceof RequestFailure) || !UNANSWERED.has(failure.code)) throw failure;
    const reloaded = await reloadWorkspaces(input.commands, input.lists).then(
      () => true,
      () => false,
    );
    const listed = useWorkspaceStore
      .getState()
      .workspaces.some((item) => item.workspaceId === input.workspaceId);
    if (!reloaded || listed) throw failure;
    return null;
  }
}

/** The step a retirement is on, so the interface can name what Lervo is doing. */
export type RetireStep = "stopping" | "removing";

/**
 * Retires a workspace (Lervo ADE sessions, "Retiring a workspace"): it stops its sessions, asks
 * the core to remove the workspace, which refuses one with changes, and returns to the start
 * screen. `onStep` hears each step as it begins. A failure rejects with the `RequestFailure`,
 * whose `coreCode` parameter names the core's refusal.
 */
export async function retireWorkspace(input: {
  host: SessionHost;
  commands: ApplicationCommands;
  lists: ListCache;
  workspaceId: string;
  /** Removes the workspace with its uncommitted changes, which the core keeps a copy of first. */
  discardChanges?: boolean;
  /** Lervo closes a finished sub-conversation: the core checks that nothing is lost (ADR-0700). */
  finished?: boolean;
  onStep?: (step: RetireStep) => void;
}): Promise<void> {
  const workspace = useWorkspaceStore
    .getState()
    .workspaces.find((item) => item.workspaceId === input.workspaceId);
  if (workspace === undefined) return;
  // The lead's session and every agent's that joined: any of them still running in the worktree
  // makes the core refuse with `workspace_in_use`.
  const sessionIds = [
    ...new Set([workspace.sessionId, ...(workspace.sessions ?? []).map((item) => item.sessionId)]),
  ];
  const statuses = useWorkspaceStore.getState().statuses;
  if (sessionIds.some((id) => statuses[id] !== undefined && statuses[id] !== "ended"))
    input.onStep?.("stopping");
  await Promise.all(sessionIds.map((sessionId) => stopSession(input.host, sessionId)));
  input.onStep?.("removing");
  // The read is not waited for: a loaded core may take long, and the outcome is known already.
  const result = await removed(input).catch((failure: unknown) => {
    if (mayHaveLeft(failure)) void readLeftFolders(input.commands, input.workspaceId);
    throw failure;
  });
  if (result === null) void readLeftFolders(input.commands, input.workspaceId);
  else noteLeftFolders(input.workspaceId, result.leftWorktrees ?? []);
  // Only a removal the person made keeps changes, so a finished sub-conversation's close, which
  // comes by itself, leaves what the last one kept on offer.
  if (input.finished !== true) {
    // A removal whose answer was lost may have kept changes, which Restore finds by the workspace.
    const uncertain = result === null;
    useKeptChanges.setState({
      restore: result?.keptChanges?.restore ?? null,
      workspaceId: uncertain || result.keptChanges !== undefined ? input.workspaceId : null,
      uncertain,
      restoring: false,
      failure: null,
    });
  }
  const store = useWorkspaceStore.getState();
  if (store.selected === input.workspaceId) store.select(null);
  // A removal the core finished late was found by loading the list again already.
  if (result !== null) await reloadWorkspaces(input.commands, input.lists).catch(() => undefined);
}
