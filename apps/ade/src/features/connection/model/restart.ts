import type { Application, HostReplacement } from "../../../ports";
import { restartApp } from "./app-update";
import { useConnectionStore } from "./store";
import { restartHost } from "./update";

/**
 * How long a relaunched window waits to offer the session host restart its relaunch planned. The
 * plan lives in the shell's process, so it never outlives a launch; the limit covers a window
 * whose session host does not offer the restart right away, such as one already current or one
 * whose core reports nothing. A restart the session host offers later, for example after a CLI
 * upgrade hours on, is a new offer the person has not pressed, so it must not restart the session
 * host and stop working agents' turns on its own. 120 s covers a cold start, the connection's
 * retries, and the core's first report several times over.
 */
export const PLANNED_HOST_RESTART_MS = 120_000;

/**
 * Restarts into everything the footer's "Lervo updated" or "Restart failed" line stands for, with
 * one press. A pending application update relaunches the window, which carries the session host
 * restart to the new window when one is pending too; otherwise the session host restarts alone.
 * A restart already running makes a second press do nothing.
 */
export async function restartForUpdates(
  application: Application,
  replacement: HostReplacement,
): Promise<void> {
  const { appUpdate, update } = useConnectionStore.getState();
  if (appUpdate.kind === "restarting" || update.kind === "restarting") return;
  const hostPending = update.kind === "available" || update.kind === "failed";
  if (appUpdate.kind === "available" || appUpdate.kind === "failed") {
    await restartApp(application, hostPending);
    return;
  }
  if (hostPending) await restartHost(replacement);
}

/**
 * Carries out a session host restart that the window before this one planned for its relaunch:
 * the first time this window offers a session host restart within `PLANNED_HOST_RESTART_MS`, it
 * restarts the session host instead, once, and clears the plan. The plan is read first and
 * cleared only once handled, so a remounted root still finds it. Returns the unbind function.
 */
export function bindPlannedHostRestart(
  application: Application,
  replacement: HostReplacement,
  now: () => number = Date.now,
): () => void {
  let bound = true;
  let unsubscribe: () => void = () => undefined;
  const handled = (restart: boolean) => {
    unsubscribe();
    void application.clearPlannedHostRestart().catch(() => undefined);
    if (restart) void restartHost(replacement);
  };
  application.plannedHostRestart().then(
    (planned) => {
      if (!bound || !planned) return;
      const deadline = now() + PLANNED_HOST_RESTART_MS;
      const settle = () => {
        if (now() > deadline) handled(false);
        else if (useConnectionStore.getState().update.kind === "available") handled(true);
      };
      unsubscribe = useConnectionStore.subscribe(settle);
      settle();
    },
    () => undefined,
  );
  return () => {
    bound = false;
    unsubscribe();
  };
}
