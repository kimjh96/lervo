import { beforeEach, describe, expect, it } from "vitest";

import type { HostMessage } from "@lervo/session-host-contract";

import {
  bindHostUpdate,
  nextUpdate,
  olderVersion,
  restartHost,
  settleHostUpdate,
  updateFor,
  useConnectionStore,
} from "../src/features/connection";
import { hostKnows } from "../src/features/connection/model/update";
import {
  type ConnectionState,
  type HostIdentity,
  type HostReplacement,
  RequestFailure,
} from "../src/ports";

function fakeReplacement(replace: () => Promise<void> = async () => undefined) {
  const listeners = new Set<(identity: HostIdentity) => void>();
  const replacement: HostReplacement & { identity: HostIdentity | null } = {
    identity: null,
    onIdentity(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replace,
    reconnect: () => undefined,
  };
  const identify = (identity: HostIdentity) => {
    replacement.identity = identity;
    for (const listener of listeners) listener(identity);
  };
  return { replacement, identify, listeners };
}

function fakeHost() {
  const messages = new Set<(message: HostMessage) => void>();
  const states = new Set<(state: ConnectionState) => void>();
  return {
    host: {
      onMessage(listener: (message: HostMessage) => void) {
        messages.add(listener);
        return () => messages.delete(listener);
      },
      onState(listener: (state: ConnectionState) => void) {
        states.add(listener);
        return () => states.delete(listener);
      },
    },
    core(outdated: boolean) {
      const notice: HostMessage = {
        kind: "notice",
        code: "core_outdated",
        parameters: { outdated },
      };
      for (const listener of messages) listener(notice);
    },
    state(state: ConnectionState) {
      for (const listener of states) listener(state);
    },
    bound: () => messages.size + states.size,
  };
}

const older = { hostVersion: "0.3.0", appVersion: "0.3.1", hostBuild: null, replaceable: true };
const current = { ...older, hostVersion: "0.3.1" };

describe("the session host update", () => {
  beforeEach(() => useConnectionStore.setState({ update: { kind: "none" } }));

  it("compares versions by major, minor, and patch", () => {
    expect(olderVersion("0.3.0", "0.3.1")).toBe(true);
    expect(olderVersion("0.9.9", "0.10.0")).toBe(true);
    expect(olderVersion("0.3.1", "0.3.1")).toBe(false);
    expect(olderVersion("0.4.0", "0.3.9")).toBe(false);
    expect(olderVersion("unknown", "0.3.1")).toBe(false);
  });

  it("lets a feature through a session host that knows its request, even one older than the app", () => {
    // The owner restarted into 0.17.4 while the 0.17.3 session host kept its sessions running.
    const restartedApp = {
      hostVersion: "0.17.3",
      appVersion: "0.17.4",
      hostBuild: null,
      replaceable: true,
    };
    expect(hostKnows(restartedApp, "images")).toBe(true);
    expect(hostKnows(restartedApp, "interrupt")).toBe(true);
    expect(hostKnows(restartedApp, "answers")).toBe(true);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.6.9" }, "images")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.9.0" }, "answers")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.4.0" }, "interrupt")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.13" }, "pageSequence")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.14" }, "pageSequence")).toBe(true);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.34" }, "syncedPages")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.35" }, "syncedPages")).toBe(true);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.27" }, "joinImages")).toBe(false);
    expect(hostKnows({ ...restartedApp, hostVersion: "0.27.28" }, "joinImages")).toBe(true);
    expect(hostKnows(null, "images")).toBe(false);
  });

  it("offers a restart only for an older session host the shell can end", () => {
    expect(updateFor(older)).toEqual({ kind: "available", reason: "host" });
    expect(updateFor({ ...older, replaceable: false })).toEqual({ kind: "none" });
    expect(updateFor({ ...older, hostVersion: "0.4.0" })).toEqual({ kind: "none" });
  });

  it("offers a restart only when the session host's own build changed, not the shared version", () => {
    // 0.19.0 to 0.20.0 left the session host as it was; the app still offered to restart it.
    const same = "326829a1deaa1ab9";
    const kept = { hostVersion: `0.19.0+${same}`, appVersion: "0.20.0", hostBuild: same };
    expect(updateFor({ ...kept, replaceable: true })).toEqual({ kind: "none" });
    expect(
      updateFor({ ...kept, hostVersion: "0.19.0+bb63fe341e910b5b", replaceable: true }),
    ).toEqual({ kind: "available", reason: "host" });
    // A session host from before builds were named is compared by version, as before.
    expect(updateFor({ ...kept, hostVersion: "0.19.0", replaceable: true })).toEqual({
      kind: "available",
      reason: "host",
    });
    // So is any session host when the shell names no build.
    expect(updateFor({ ...kept, hostBuild: null, replaceable: true })).toEqual({
      kind: "available",
      reason: "host",
    });
    // An older application leaves a newer session host of another build alone (Orin, #1027).
    expect(
      updateFor({
        hostVersion: "0.21.0+bb63fe341e910b5b",
        appVersion: "0.20.0",
        hostBuild: same,
        replaceable: true,
      }),
    ).toEqual({ kind: "none" });
    // A session host of another build and the same version, as a development build, is offered.
    expect(
      updateFor({ ...kept, hostVersion: "0.20.0+bb63fe341e910b5b", replaceable: true }),
    ).toEqual({ kind: "available", reason: "host" });
    // The build is no part of the version a feature asks for.
    expect(hostKnows({ ...kept, replaceable: true }, "messages")).toBe(true);
  });

  it("offers a restart for a current session host whose resident core runs an outdated CLI", () => {
    expect(updateFor(current, true)).toEqual({ kind: "available", reason: "core" });
    expect(updateFor(current, false)).toEqual({ kind: "none" });
    expect(updateFor({ ...current, replaceable: false }, true)).toEqual({ kind: "none" });
    // Restarting an older session host starts a current core too, so it is named once.
    expect(updateFor(older, true)).toEqual({ kind: "available", reason: "host" });
  });

  it("follows each connection's identity until unbound", () => {
    const fake = fakeReplacement();
    const host = fakeHost();
    fake.replacement.identity = older;
    const unbind = bindHostUpdate(fake.replacement, host.host);
    expect(useConnectionStore.getState().update).toEqual({ kind: "available", reason: "host" });
    // Another session host answered in the older one's place, so the line says it restarted.
    fake.identify(current);
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarted" });
    fake.identify(current);
    expect(useConnectionStore.getState().update).toEqual({ kind: "none" });
    unbind();
    expect(fake.listeners.size).toBe(0);
    expect(host.bound()).toBe(0);
  });

  it("follows the session host's word on its core, and forgets it when the connection ends", () => {
    const fake = fakeReplacement();
    const host = fakeHost();
    fake.replacement.identity = current;
    const unbind = bindHostUpdate(fake.replacement, host.host);
    host.core(true);
    expect(useConnectionStore.getState().update).toEqual({ kind: "available", reason: "core" });
    host.core(false);
    expect(useConnectionStore.getState().update).toEqual({ kind: "none" });
    host.core(true);
    host.state("reconnecting");
    fake.identify(current);
    expect(useConnectionStore.getState().update).toEqual({ kind: "none" });
    unbind();
  });

  it("ends a restart for an outdated core once the new session host has nothing newer", async () => {
    const fake = fakeReplacement();
    const host = fakeHost();
    fake.replacement.identity = current;
    const unbind = bindHostUpdate(fake.replacement, host.host);
    host.core(true);
    await restartHost(fake.replacement);
    // The old session host, still shutting down, repeats that its core is outdated.
    host.core(false);
    host.core(true);
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarting" });
    host.state("reconnecting");
    fake.identify(current);
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarted" });
    unbind();
  });

  it("says afterwards that a session host replaced itself with the installed one", () => {
    const fake = fakeReplacement();
    const host = fakeHost();
    const installed = "0.28.1+2222222222222222";
    const own = { hostVersion: "0.28.0+1111111111111111", appVersion: "0.28.1" };
    fake.replacement.identity = { ...own, hostBuild: "2222222222222222", replaceable: true };
    const unbind = bindHostUpdate(fake.replacement, host.host);
    expect(useConnectionStore.getState().update).toEqual({ kind: "available", reason: "host" });
    host.state("reconnecting");
    fake.identify({
      ...own,
      hostVersion: installed,
      hostBuild: "2222222222222222",
      replaceable: true,
    });
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarted" });
    settleHostUpdate();
    // The same session host reached again, as after a lost connection, says nothing.
    fake.identify({
      ...own,
      hostVersion: installed,
      hostBuild: "2222222222222222",
      replaceable: true,
    });
    expect(useConnectionStore.getState().update).toEqual({ kind: "none" });
    unbind();
  });

  it("states a self-replacement only once the new session host has nothing newer to offer", () => {
    expect(nextUpdate({ kind: "none" }, current, false, older)).toEqual({ kind: "restarted" });
    expect(nextUpdate({ kind: "none" }, current, true, older)).toEqual({
      kind: "available",
      reason: "core",
    });
    expect(nextUpdate({ kind: "none" }, current, false, current)).toEqual({ kind: "none" });
    expect(nextUpdate({ kind: "none" }, current, false, null)).toEqual({ kind: "none" });
  });

  it("shows the restart in progress, or the shell's code when it fails", async () => {
    await restartHost(fakeReplacement().replacement);
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarting" });
    const failing = fakeReplacement(() =>
      Promise.reject(new RequestFailure("host_replace_unavailable")),
    );
    await restartHost(failing.replacement);
    expect(useConnectionStore.getState().update).toEqual({
      kind: "failed",
      code: "host_replace_unavailable",
    });
  });

  it("ends a restart only when a session host that is not older answers, and says so", () => {
    const restarting = { kind: "restarting" } as const;
    expect(nextUpdate(restarting, older)).toEqual(restarting);
    expect(nextUpdate(restarting, current, true)).toEqual(restarting);
    expect(nextUpdate(restarting, current)).toEqual({ kind: "restarted" });
    expect(nextUpdate({ kind: "none" }, current)).toEqual({ kind: "none" });
    useConnectionStore.setState({ update: { kind: "restarted" } });
    settleHostUpdate();
    expect(useConnectionStore.getState().update).toEqual({ kind: "none" });
  });
});
