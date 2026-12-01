import { beforeEach, describe, expect, it } from "vitest";

import {
  footerLine,
  footerNotices,
  type Notice,
  type NoticeSources,
} from "../src/features/connection/model/notices";
import {
  bindPlannedHostRestart,
  PLANNED_HOST_RESTART_MS,
  restartForUpdates,
} from "../src/features/connection/model/restart";
import { useConnectionStore } from "../src/features/connection/model/store";
import { lineWraps } from "../src/features/connection/view/line-fit";
import type { Application, HostIdentity, HostReplacement } from "../src/ports";

const quiet: NoticeSources = {
  state: "connected",
  update: { kind: "none" },
  appUpdate: { kind: "none" },
};

const kinds = (sources: Partial<NoticeSources>) =>
  footerNotices({ ...quiet, ...sources }).map((notice) => notice.kind);

function fakes(options: { planned?: boolean; restart?: () => Promise<unknown> } = {}) {
  let planned = options.planned ?? false;
  const calls: string[] = [];
  const application: Application = {
    versions: async () => ({ running: "0.17.0", installed: "0.18.0" }),
    restart: async ({ restartHost }) => {
      calls.push(restartHost ? "app+host" : "app");
      return options.restart?.();
    },
    plannedHostRestart: async () => planned,
    clearPlannedHostRestart: async () => {
      calls.push("clear");
      planned = false;
    },
  };
  const replacement: HostReplacement = {
    identity: null as HostIdentity | null,
    onIdentity: () => () => undefined,
    replace: async () => {
      calls.push("host");
    },
    reconnect: () => calls.push("reconnect"),
  };
  return { application, replacement, calls, planned: () => planned };
}

/** Lets the plan's read settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the sidebar footer's notices", () => {
  beforeEach(() => useConnectionStore.setState({ ...quiet }));

  it("shows nothing while connected with nothing pending", () => {
    expect(footerLine(footerNotices(quiet))).toBeNull();
  });

  it("orders the notices that count by urgency, and lists one wait after them", () => {
    expect(
      kinds({
        state: "unavailable",
        update: { kind: "failed", code: "host_replace_failed" },
        appUpdate: { kind: "available", version: "0.18.0" },
      }),
    ).toEqual(["startFailed", "restartFailed", "updated"]);
    expect(
      kinds({ state: "reconnecting", appUpdate: { kind: "available", version: "0.18.0" } }),
    ).toEqual(["updated", "reconnecting"]);
    // A session host restart's wait stands for the connection's.
    expect(kinds({ state: "reconnecting", update: { kind: "restarting" } })).toEqual([
      "restarting",
    ]);
    expect(kinds({ state: "connecting" })).toEqual(["connecting"]);
    // An application restart closes the window before a wait could show.
    expect(kinds({ appUpdate: { kind: "restarting" } })).toEqual([]);
  });

  it("shows the most urgent notice with +N for the others that count, never for waits", () => {
    const line = footerLine(
      footerNotices({
        state: "unavailable",
        update: { kind: "available", reason: "host" },
        appUpdate: { kind: "none" },
      }),
    );
    expect(line?.top.kind).toBe("startFailed");
    expect(line?.more).toBe(1);
    expect(line?.counted.map((notice) => notice.kind)).toEqual(["startFailed", "updated"]);
    const waiting = footerLine(footerNotices({ ...quiet, state: "reconnecting" }));
    expect(waiting).toMatchObject({ top: { kind: "reconnecting" }, more: 0, counted: [] });
    const updated = footerLine(
      footerNotices({
        ...quiet,
        state: "reconnecting",
        appUpdate: { kind: "available", version: "0.18.0" },
      }),
    );
    expect(updated).toMatchObject({ top: { kind: "updated" }, more: 0 });
  });

  it("ranks a Hub that stopped answering under a session host that cannot start", () => {
    const hub: Notice = { kind: "hubUnreachable", since: 0 };
    const start: Notice = { kind: "startFailed", code: "session_host_unavailable" };
    const update: Notice = { kind: "updated", stopsTurns: false };
    expect(footerLine([start, hub, update])).toMatchObject({ top: start, more: 2 });
    expect(footerLine([hub, update])).toMatchObject({ top: hub, more: 1 });
  });

  it("shows Restarted only when nothing else is listed", () => {
    expect(kinds({ update: { kind: "restarted" } })).toEqual(["restarted"]);
    const line = footerLine(
      footerNotices({
        ...quiet,
        update: { kind: "restarted" },
        appUpdate: { kind: "available", version: "0.18.0" },
      }),
    );
    expect(line).toMatchObject({ top: { kind: "updated" }, more: 0 });
  });

  it("says a session host restart stops working agents' turns, and an app-only one does not", () => {
    expect(
      footerNotices({ ...quiet, appUpdate: { kind: "available", version: "0.18.0" } }),
    ).toEqual([{ kind: "updated", stopsTurns: false }]);
    expect(footerNotices({ ...quiet, update: { kind: "available", reason: "core" } })).toEqual([
      { kind: "updated", stopsTurns: true },
    ]);
    expect(
      footerNotices({
        ...quiet,
        update: { kind: "available", reason: "host" },
        appUpdate: { kind: "available", version: "0.18.0" },
      }),
    ).toEqual([{ kind: "updated", stopsTurns: true }]);
  });
});

describe("one restart for every pending update", () => {
  beforeEach(() => useConnectionStore.setState({ ...quiet }));

  it("restarts the session host alone when only it is pending", async () => {
    const fake = fakes();
    useConnectionStore.setState({ update: { kind: "available", reason: "host" } });
    await restartForUpdates(fake.application, fake.replacement);
    expect(fake.calls).toEqual(["host"]);
  });

  it("relaunches the application alone when only it is pending", async () => {
    const fake = fakes({ restart: () => new Promise(() => undefined) });
    useConnectionStore.setState({ appUpdate: { kind: "available", version: "0.18.0" } });
    void restartForUpdates(fake.application, fake.replacement);
    await Promise.resolve();
    expect(fake.calls).toEqual(["app"]);
  });

  it("relaunches with the session host restart when both are pending", async () => {
    const fake = fakes({ restart: () => new Promise(() => undefined) });
    useConnectionStore.setState({
      update: { kind: "failed", code: "host_replace_failed" },
      appUpdate: { kind: "available", version: "0.18.0" },
    });
    void restartForUpdates(fake.application, fake.replacement);
    await Promise.resolve();
    expect(fake.calls).toEqual(["app+host"]);
  });

  it("does nothing on a second press while the window relaunches, and offers no Restart", async () => {
    const fake = fakes({ restart: () => new Promise(() => undefined) });
    useConnectionStore.setState({
      update: { kind: "available", reason: "host" },
      appUpdate: { kind: "available", version: "0.18.0" },
    });
    void restartForUpdates(fake.application, fake.replacement);
    await Promise.resolve();
    expect(useConnectionStore.getState().appUpdate).toEqual({ kind: "restarting" });
    await restartForUpdates(fake.application, fake.replacement);
    expect(fake.calls).toEqual(["app+host"]);
    expect(footerNotices(useConnectionStore.getState())).toEqual([]);
  });

  it("does nothing on a second press while the session host restarts", async () => {
    const fake = fakes();
    useConnectionStore.setState({ update: { kind: "restarting" } });
    await restartForUpdates(fake.application, fake.replacement);
    expect(fake.calls).toEqual([]);
  });

  it("restarts the session host once in the relaunched window, when it offers the restart", async () => {
    const fake = fakes({ planned: true });
    const unbind = bindPlannedHostRestart(fake.application, fake.replacement, () => 0);
    await settled();
    expect(fake.calls).toEqual([]);
    useConnectionStore.setState({ update: { kind: "available", reason: "host" } });
    expect(fake.calls).toEqual(["clear", "host"]);
    expect(useConnectionStore.getState().update).toEqual({ kind: "restarting" });
    useConnectionStore.setState({ update: { kind: "available", reason: "host" } });
    expect(fake.calls).toEqual(["clear", "host"]);
    unbind();
  });

  it("leaves a later offer to the person, since nobody pressed Restart for it", async () => {
    const fake = fakes({ planned: true });
    let time = 0;
    const unbind = bindPlannedHostRestart(fake.application, fake.replacement, () => time);
    await settled();
    time = PLANNED_HOST_RESTART_MS + 1;
    useConnectionStore.setState({ update: { kind: "available", reason: "host" } });
    expect(fake.calls).toEqual(["clear"]);
    unbind();
  });

  it("restarts nothing without a plan", async () => {
    const fake = fakes();
    const unbind = bindPlannedHostRestart(fake.application, fake.replacement);
    await settled();
    useConnectionStore.setState({ update: { kind: "available", reason: "host" } });
    expect(fake.calls).toEqual([]);
    unbind();
  });

  it("reads the plan first, so a root unbound before the read still leaves it for the next", async () => {
    const fake = fakes({ planned: true });
    bindPlannedHostRestart(fake.application, fake.replacement)();
    await settled();
    expect(fake.planned()).toBe(true);
    const unbind = bindPlannedHostRestart(fake.application, fake.replacement);
    await settled();
    useConnectionStore.setState({ update: { kind: "available", reason: "core" } });
    expect(fake.calls).toEqual(["clear", "host"]);
    unbind();
  });
});

describe("whether a footer line's action moves to a second row", () => {
  // The 232 px sidebar's line: 212 px of room, a 7 px dot, 6 px gaps, "+1" with its gap after the
  // sentence, and "Try again".
  const line = { room: 212, dot: 7, headGap: 6, more: 27, lineGap: 6, control: 70 };

  it("keeps a sentence and +N that fit beside the action on one row, by width alone", () => {
    expect(lineWraps({ ...line, sentence: 90 })).toBe(false);
    expect(lineWraps({ ...line, sentence: 122 })).toBe(true);
    // The same sentence at the 160 px minimum.
    expect(lineWraps({ ...line, room: 140, sentence: 90 })).toBe(true);
    // Without +N, a sentence a little longer still fits.
    expect(lineWraps({ ...line, more: 0, sentence: 115 })).toBe(false);
  });

  it("keeps a line that fits to within half a pixel on one row", () => {
    expect(lineWraps({ ...line, sentence: 96.4 })).toBe(false);
    expect(lineWraps({ ...line, sentence: 96.6 })).toBe(true);
  });

  it("never moves anything for a line without an action or caret", () => {
    expect(lineWraps({ ...line, control: 0, sentence: 400 })).toBe(false);
  });
});
