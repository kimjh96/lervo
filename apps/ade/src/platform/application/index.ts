import { invoke } from "@tauri-apps/api/core";

import type { Application, ApplicationVersions } from "../../ports/application";

const PLANNED_HOST_RESTART_KEY = "lervo.plannedHostRestart";

/**
 * The installed application through the shell (ADE session-host protocol, "Transport"). A planned
 * session host restart is kept in the webview's local storage, which the relaunched window shares.
 * An unreadable record reads as none, and a refused write leaves no plan.
 */
export function shellApplication(storage: Storage = localStorage): Application {
  return {
    versions: () => invoke<ApplicationVersions>("app_versions"),
    restart: () => invoke("app_restart"),
    plannedHostRestart() {
      const at = Number(storage.getItem(PLANNED_HOST_RESTART_KEY) ?? Number.NaN);
      return Number.isFinite(at) ? at : null;
    },
    planHostRestart(at) {
      try {
        if (at === null) storage.removeItem(PLANNED_HOST_RESTART_KEY);
        else storage.setItem(PLANNED_HOST_RESTART_KEY, String(at));
      } catch {
        // Full or refused: the relaunched window offers the session host restart instead.
      }
    },
  };
}
