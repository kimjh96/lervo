import type { Application, ApplicationVersions } from "../../../ports";
import { type AppUpdate, useConnectionStore } from "./store";
import { olderVersion } from "./update";

/** The update the installed bundle offers: a newer version than the running one. */
export function appUpdateFor(versions: ApplicationVersions): AppUpdate {
  const { running, installed } = versions;
  return installed !== null && olderVersion(running, installed)
    ? { kind: "available", version: installed }
    : { kind: "none" };
}

/**
 * The update after a check. A running restart ends the process, so no check changes it, and a
 * failure stays shown while the bundle still names the version that failed to start.
 */
export function nextAppUpdate(current: AppUpdate, versions: ApplicationVersions): AppUpdate {
  if (current.kind === "restarting") return current;
  const next = appUpdateFor(versions);
  return current.kind === "failed" && next.kind === "available" && next.version === current.version
    ? current
    : next;
}

/**
 * Reads the versions now and on each `watch` signal, which the composition root gives while the
 * window is seen, and offers a restart when a newer bundle was installed under this one. Nothing
 * restarts without the user. A failed read offers nothing. Returns the unbind function.
 */
export function bindAppUpdate(
  application: Application,
  watch: (check: () => void) => () => void,
): () => void {
  let bound = true;
  const check = () => {
    application.versions().then(
      (versions) => {
        if (bound)
          useConnectionStore.setState((store) => ({
            appUpdate: nextAppUpdate(store.appUpdate, versions),
          }));
      },
      () => undefined,
    );
  };
  check();
  const unwatch = watch(check);
  return () => {
    bound = false;
    unwatch();
  };
}

/**
 * Relaunches from the installed bundle. The session host outlives the window, so working agents
 * keep working, and the new window meets them; it offers its own session host restart when the
 * running one is older, or, with `restartHost`, restarts it at once. The process exits, so any
 * answer means the window kept running.
 */
export async function restartApp(application: Application, restartHost = false): Promise<void> {
  const update = useConnectionStore.getState().appUpdate;
  if (update.kind !== "available" && update.kind !== "failed") return;
  useConnectionStore.setState({ appUpdate: { kind: "restarting" } });
  await application.restart({ restartHost }).catch(() => undefined);
  useConnectionStore.setState({
    appUpdate: { kind: "failed", version: update.version, code: "app_restart_failed" },
  });
}
