import { beforeEach, describe, expect, it } from "vitest";

import {
  footerLine,
  footerNotices,
  type Notice,
  noticeAction,
  noticeKey,
  type NoticeSources,
} from "../src/features/connection/model/notices";
import {
  bindPlannedHostRestart,
  PLANNED_HOST_RESTART_MS,
  restartForUpdates,
} from "../src/features/connection/model/restart";
import { useConnectionStore } from "../src/features/connection/model/store";
import type { Application, HostIdentity, HostReplacement } from "../src/ports";

const quiet: NoticeSources = {
  state: "connected",
  update: { kind: "none" },
  appUpdate: { kind: "none" },
  knowledgeEmpty: false,
  coreFailure: null,
  attention: null,
  turns: 0,
};
const { knowledgeEmpty: _, turns: __, ...connected } = quiet;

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

describe("what only a person can solve", () => {
  const problem = (id: string) => ({
    id,
    code: "git_index_lock_stale",
    path: ".git/index.lock",
    name: null,
    command: null,
    reason: null,
  });

  it("lists each problem and one line for what is not known, above every wait", () => {
    const attention = { items: [problem("a"), problem("b")], unread: ["cli_resident_stale"] };
    expect(kinds({ knowledgeEmpty: true, state: "reconnecting", attention })).toEqual([
      "knowledgeEmpty",
      "attention",
      "attention",
      "attentionUnread",
      "reconnecting",
    ]);
    expect(footerLine(footerNotices({ ...quiet, attention }))?.more).toBe(2);
    expect(new Set(footerNotices({ ...quiet, attention }).map(noticeKey)).size).toBe(3);
  });

  it("shows nothing while nothing needs a person", () => {
    expect(kinds({ attention: { items: [], unread: [] } })).toEqual([]);
  });
});

describe("the sidebar footer's notices", () => {
  beforeEach(() => useConnectionStore.setState({ ...connected }));

  it("shows nothing while connected with nothing pending", () => {
    expect(footerLine(footerNotices(quiet))).toBeNull();
  });

  it("says that Lervo could not start while the app runs and its core does not", () => {
    expect(footerNotices({ ...quiet, coreFailure: "core_program_not_found" })).toEqual([
      { kind: "startFailed", of: "core", code: "core_program_not_found" },
    ]);
    // A session host that cannot be reached says it once.
    expect(
      footerNotices({ ...quiet, state: "unavailable", coreFailure: "core_program_not_found" }),
    ).toEqual([{ kind: "startFailed", of: "sessionHost", code: "session_host_unavailable" }]);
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
        ...quiet,
        state: "unavailable",
        update: { kind: "available", reason: "host" },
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
    const start: Notice = {
      kind: "startFailed",
      of: "sessionHost",
      code: "session_host_unavailable",
    };
    const update: Notice = { kind: "updated", stops: null };
    expect(footerLine([start, hub, update])).toMatchObject({ top: start, more: 2 });
    expect(footerLine([hub, update])).toMatchObject({ top: hub, more: 1 });
  });

  it("says a host has no Lervo knowledge under a restart offer, and above every wait", () => {
    expect(kinds({ knowledgeEmpty: true })).toEqual(["knowledgeEmpty"]);
    expect(
      kinds({
        state: "reconnecting",
        appUpdate: { kind: "available", version: "0.18.0" },
        knowledgeEmpty: true,
      }),
    ).toEqual(["updated", "knowledgeEmpty", "reconnecting"]);
    // It counts, so it opens with a detail and stands behind "+N" under a more urgent line.
    const line = footerLine(
      footerNotices({ ...quiet, state: "unavailable", knowledgeEmpty: true }),
    );
    expect(line).toMatchObject({ top: { kind: "startFailed" }, more: 1 });
    expect(
      footerLine(footerNotices({ ...quiet, state: "connecting", knowledgeEmpty: true })),
    ).toMatchObject({ top: { kind: "knowledgeEmpty" }, more: 0 });
    // "Restarted" waits for it to leave, as for any other notice.
    expect(
      footerLine(footerNotices({ ...quiet, update: { kind: "restarted" }, knowledgeEmpty: true })),
    ).toMatchObject({ top: { kind: "knowledgeEmpty" } });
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

  it("counts the turns a session host restart stops now, and none for an app-only one", () => {
    const app = { appUpdate: { kind: "available", version: "0.18.0" } } as const;
    expect(footerNotices({ ...quiet, ...app, turns: 2 })).toEqual([
      { kind: "updated", stops: null },
    ]);
    expect(footerNotices({ ...quiet, update: { kind: "available", reason: "core" } })).toEqual([
      { kind: "updated", stops: 0 },
    ]);
    expect(
      footerNotices({ ...quiet, ...app, update: { kind: "available", reason: "host" }, turns: 2 }),
    ).toEqual([{ kind: "updated", stops: 2 }]);
  });
});

describe("what a notice's button does (pli_1ba304e2)", () => {
  it("retries the core for a core that could not start, whatever its code", () => {
    for (const code of ["core_unavailable", "core_program_not_found", "core_program_denied"])
      expect(noticeAction({ kind: "startFailed", of: "core", code })).toBe("retryCore");
  });

  it("reconnects the session host for a session host that could not start", () => {
    expect(noticeAction({ kind: "startFailed", of: "sessionHost", code: "core_unavailable" })).toBe(
      "reconnect",
    );
  });

  it("restarts for updates from every other notice", () => {
    expect(noticeAction({ kind: "updated", stops: 0 })).toBe("restart");
    expect(noticeAction({ kind: "restartFailed", code: "application_restart_failed" })).toBe(
      "restart",
    );
  });
});

describe("one restart for every pending update", () => {
  beforeEach(() => useConnectionStore.setState({ ...connected }));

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
