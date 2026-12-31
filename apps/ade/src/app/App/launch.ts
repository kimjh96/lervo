import { useEffect, useLayoutEffect, useState } from "react";
import { fadesOf } from "@lervo/ui";

import { listSettled, managesAgents, useAgentStore } from "../../features/agents";
import { useConnectionStore } from "../../features/connection";
import { useCurrentProject } from "../../features/projects";
import { useWorkspaceStore } from "../../features/workspaces";
import type { ConnectionState } from "../../ports";

/**
 * The launch wait (ADE performance, "Budgets"): the launch view never holds the first screen for
 * the core's lists longer, counted from the window's navigation start, so that a conversation can
 * be used within 2 s of launch.
 */
export const launchLimitMs = 1_300;

/** The launch view's element, which `index.html` draws before any script runs. */
export const LAUNCH_VIEW_ID = "launch";

/** The performance mark set as the first screen takes the launch view's place. */
const LAUNCHED_MARK = "lervo:launched";

export interface LaunchProgress {
  readonly connection: ConnectionState;
  /**
   * Whether the core's first lists loaded or failed. The lists kept from the last launch stand in
   * only once the wait passes, so a kept list the core no longer holds, such as projects
   * removed outside the ADE, never shows and is then replaced.
   */
  readonly listsSettled: boolean;
  /**
   * Whether the current project's agents loaded or failed, or there are none to ask for. The team
   * kept from the last launch stands in only once the wait passes, as the lists do.
   */
  readonly teamSettled: boolean;
  /** Whether the views the first screen shows from what is stored have loaded or failed. */
  readonly viewsReady: boolean;
  /** Whether the launch wait has passed since the window's navigation start. */
  readonly waitPassed: boolean;
}

/**
 * Whether the first screen may replace the launch view: its views are ready and its lists
 * and team have loaded or failed or the session host is unavailable, or the launch wait has passed.
 */
export function launchReady(progress: LaunchProgress): boolean {
  const { connection, listsSettled, teamSettled, viewsReady, waitPassed } = progress;
  return (
    waitPassed || (viewsReady && ((listsSettled && teamSettled) || connection === "unavailable"))
  );
}

/**
 * Whether the first screen has no team left to wait for. Without the core's lists there is no
 * project to ask for, and an older core answers no agent command.
 */
function useTeamSettled(): boolean {
  const loaded = useWorkspaceStore((store) => store.loaded);
  const managed = useWorkspaceStore((store) => managesAgents(store.advertisedCommands));
  const projectId = useCurrentProject()?.projectId ?? null;
  const settled = useAgentStore((store) => store.projectId === projectId && listSettled(store));
  return !loaded || !managed || projectId === null || settled;
}

/**
 * Whether the first screen shows. Until it does, the launch view in `index.html` stays; then it
 * fades out as the frame fades in, on one clock over `motion.duration.enter`, and leaves the
 * document, and the answer stays true.
 */
export function useLaunched(viewsReady: boolean): boolean {
  const connection = useConnectionStore((store) => store.state);
  const listsSettled = useWorkspaceStore((store) => store.loaded || store.listFailure !== null);
  const teamSettled = useTeamSettled();
  const [waitPassed, setWaitPassed] = useState(() => performance.now() >= launchLimitMs);
  // The first screen never goes back to the launch view, even if the connection changes again.
  const [launched, setLaunched] = useState(false);
  if (!launched && launchReady({ connection, listsSettled, teamSettled, viewsReady, waitPassed }))
    setLaunched(true);

  useEffect(() => {
    if (launched || waitPassed) return;
    const timer = setTimeout(() => setWaitPassed(true), launchLimitMs - performance.now());
    return () => clearTimeout(timer);
  }, [launched, waitPassed]);
  useLaunchViewLeaves(launched);
  return launched;
}

/**
 * Fades the launch view out once `launched`, before the frame's first paint, so the mark starts
 * leaving in the frame the frame starts fading in and both cross on one clock.
 */
export function useLaunchViewLeaves(launched: boolean): void {
  useLayoutEffect(() => {
    if (launched) leaveLaunchView();
  }, [launched]);
}

/**
 * Fades the launch view out and removes it once its own fade ends, however late the first frame
 * comes; a document without one is left as it is.
 */
function leaveLaunchView(): void {
  const view = document.getElementById(LAUNCH_VIEW_ID);
  if (view === null || view.dataset.leaving !== undefined) return;
  performance.mark(LAUNCHED_MARK);
  view.dataset.leaving = "";
  void Promise.allSettled(fadesOf(view).map((fade) => fade.finished)).then(() => view.remove());
}
