import { invoke } from "@tauri-apps/api/core";

import type { Application, ApplicationVersions } from "../../ports/application";

/** The installed application through the shell (ADE session-host protocol, "Transport"). */
export function shellApplication(): Application {
  return {
    versions: () => invoke<ApplicationVersions>("app_versions"),
    restart: () => invoke("app_restart"),
  };
}
