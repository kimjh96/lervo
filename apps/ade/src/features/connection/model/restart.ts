import type { Application, HostReplacement } from "../../../ports";
import { restartApp } from "./app-update";
import { useConnectionStore } from "./store";
import { restartHost } from "./update";

/**
 * How long a planned session host restart waits for the relaunched window to offer it. A plan
 * older than this belongs to a relaunch that never came, so it restarts nothing.
 */
export const PLANNED_HOST_RESTART_MS = 120_000;

/**
 * Restarts into everything the footer's "Lervo updated" or "Restart failed" line stands for, with
 * one press. A pending application update relaunches the window first, after recording that the
 * session host restarts next, so the relaunched window restarts it; a window that kept running
 * drops the record. Otherwise the session host restarts alone.
 */
export async function restartForUpdates(
  application: Application,
  replacement: HostReplacement,
  now: () => number = Date.now,
): Promise<void> {
  const { appUpdate, update } = useConnectionStore.getState();
  const hostPending = update.kind === "available" || update.kind === "failed";
  if (appUpdate.kind === "available" || appUpdate.kind === "failed") {
    if (hostPending) application.planHostRestart(now());
    await restartApp(application);
    if (hostPending) application.planHostRestart(null);
    return;
  }
  if (hostPending) await restartHost(replacement);
}

/**
 * Carries out a session host restart that the window before this one planned: the first time this
 * window offers a session host restart, it restarts the session host instead, once. A plan that is
 * older than `PLANNED_HOST_RESTART_MS` is dropped. Returns the unbind function.
 */
export function bindPlannedHostRestart(
  application: Application,
  replacement: HostReplacement,
  now: () => number = Date.now,
): () => void {
  const planned = application.plannedHostRestart();
  if (planned === null) return () => undefined;
  const deadline = planned + PLANNED_HOST_RESTART_MS;
  let unsubscribe: () => void = () => undefined;
  const settle = () => {
    if (now() > deadline) {
      application.planHostRestart(null);
      unsubscribe();
      return;
    }
    if (useConnectionStore.getState().update.kind !== "available") return;
    application.planHostRestart(null);
    unsubscribe();
    void restartHost(replacement);
  };
  unsubscribe = useConnectionStore.subscribe(settle);
  settle();
  return () => unsubscribe();
}
