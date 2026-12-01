import { invoke } from "@tauri-apps/api/core";

import type { Application, ApplicationVersions } from "../../ports/application";

/**
 * The installed application through the shell (ADE session-host protocol, "Transport"). A planned
 * session host restart travels with the relaunch as the new process's argument, so it never
 * depends on the old window's storage reaching the disk before the process exits.
 */
export function shellApplication(): Application {
  return {
    versions: () => invoke<ApplicationVersions>("app_versions"),
    restart: ({ restartHost }) => invoke("app_restart", { restartHost }),
    plannedHostRestart: () => invoke<boolean>("app_planned_host_restart"),
    clearPlannedHostRestart: () => invoke<void>("app_clear_planned_host_restart"),
  };
}
