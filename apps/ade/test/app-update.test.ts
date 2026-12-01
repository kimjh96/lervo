import { beforeEach, describe, expect, it } from "vitest";

import {
  appUpdateFor,
  bindAppUpdate,
  nextAppUpdate,
  restartApp,
  useConnectionStore,
} from "../src/features/connection";
import type { Application, ApplicationVersions } from "../src/ports";

const newer = { running: "0.15.0", installed: "0.16.0" };

function fakeApplication(
  versions: () => Promise<ApplicationVersions>,
  restart: () => Promise<unknown> = () => new Promise(() => undefined),
): Application {
  return {
    versions,
    restart,
    plannedHostRestart: async () => false,
    clearPlannedHostRestart: async () => undefined,
  };
}

/** Lets the versions' promise settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the application update", () => {
  beforeEach(() => useConnectionStore.setState({ appUpdate: { kind: "none" } }));

  it("offers a restart only when the installed bundle names a newer version", () => {
    expect(appUpdateFor(newer)).toEqual({ kind: "available", version: "0.16.0" });
    expect(appUpdateFor({ ...newer, installed: "0.15.0" })).toEqual({ kind: "none" });
    expect(appUpdateFor({ ...newer, installed: "0.14.2" })).toEqual({ kind: "none" });
    expect(appUpdateFor({ ...newer, installed: null })).toEqual({ kind: "none" });
    expect(appUpdateFor({ ...newer, installed: "unknown" })).toEqual({ kind: "none" });
  });

  it("keeps a running restart, and a failure while the same version is installed", () => {
    const restarting = { kind: "restarting" } as const;
    expect(nextAppUpdate(restarting, { ...newer, installed: "0.17.0" })).toEqual(restarting);
    const failed = { kind: "failed", version: "0.16.0", code: "app_restart_failed" } as const;
    expect(nextAppUpdate(failed, newer)).toEqual(failed);
    expect(nextAppUpdate(failed, { ...newer, installed: "0.17.0" })).toEqual({
      kind: "available",
      version: "0.17.0",
    });
    expect(nextAppUpdate(failed, { ...newer, installed: "0.15.0" })).toEqual({ kind: "none" });
  });

  it("checks at once and on each signal until unbound, and a failed read offers nothing", async () => {
    let installed: string | null = "0.15.0";
    let signal: (() => void) | undefined;
    let watching = false;
    const unbind = bindAppUpdate(
      fakeApplication(async () => ({ running: "0.15.0", installed })),
      (check) => {
        signal = check;
        watching = true;
        return () => {
          watching = false;
        };
      },
    );
    await settle();
    expect(useConnectionStore.getState().appUpdate).toEqual({ kind: "none" });
    installed = "0.16.0";
    signal?.();
    await settle();
    expect(useConnectionStore.getState().appUpdate).toEqual({
      kind: "available",
      version: "0.16.0",
    });
    unbind();
    expect(watching).toBe(false);
    installed = "0.17.0";
    signal?.();
    await settle();
    expect(useConnectionStore.getState().appUpdate).toEqual({
      kind: "available",
      version: "0.16.0",
    });

    useConnectionStore.setState({ appUpdate: { kind: "none" } });
    const stop = bindAppUpdate(
      fakeApplication(() => Promise.reject(new Error("ipc"))),
      () => () => undefined,
    );
    await settle();
    expect(useConnectionStore.getState().appUpdate).toEqual({ kind: "none" });
    stop();
  });

  it("shows the restart running, and the shell's code when the window keeps running", async () => {
    useConnectionStore.setState({ appUpdate: { kind: "available", version: "0.16.0" } });
    void restartApp(fakeApplication(async () => newer));
    expect(useConnectionStore.getState().appUpdate).toEqual({ kind: "restarting" });

    useConnectionStore.setState({ appUpdate: { kind: "available", version: "0.16.0" } });
    await restartApp(
      fakeApplication(
        async () => newer,
        () => Promise.reject(new Error("ipc")),
      ),
    );
    expect(useConnectionStore.getState().appUpdate).toEqual({
      kind: "failed",
      version: "0.16.0",
      code: "app_restart_failed",
    });

    useConnectionStore.setState({ appUpdate: { kind: "available", version: "0.16.0" } });
    await restartApp(
      fakeApplication(
        async () => newer,
        async () => undefined,
      ),
    );
    expect(useConnectionStore.getState().appUpdate).toMatchObject({
      kind: "failed",
      code: "app_restart_failed",
    });
  });

  it("restarts nothing when no update is offered", async () => {
    let restarted = false;
    await restartApp(
      fakeApplication(
        async () => newer,
        async () => {
          restarted = true;
        },
      ),
    );
    expect(restarted).toBe(false);
    expect(useConnectionStore.getState().appUpdate).toEqual({ kind: "none" });
  });
});
