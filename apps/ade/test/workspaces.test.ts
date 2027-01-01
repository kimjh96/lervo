import type { ClientMessage, HostMessage } from "@lervo/session-host-contract";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  bindWorkspaces,
  notePainted,
  reloadWorkspaces,
  restoreWorkspaces,
} from "../src/features/workspaces/model/controller";
import { ARRIVAL_MS } from "../src/features/workspaces/model/arrivals";
import {
  arrivals,
  groupByRepository,
  notificationFor,
  visibleStatus,
} from "../src/features/workspaces/model/decisions";
import { useWorkspaceStore } from "../src/features/workspaces/model/store";
import type { Workspace } from "../src/features/workspaces/model/types";
import {
  type HostTransport,
  SessionHostClient,
  SessionHostCommands,
  type ShellMessage,
} from "../src/platform/session-host";
import { type ApplicationCommands, type ListCache, type Lists, RequestFailure } from "../src/ports";
import { reachedHost } from "./reached-host";

function workspace(id: string, repositoryName: string, preparedAt: string): Workspace {
  return {
    workspaceId: id,
    projectId: "prj_1",
    repositoryName,
    branch: `lervo/${id}`,
    title: `Title ${id}`,
    provider: "claude",
    conversationMode: "native",
    sessionId: `session-${id}`,
    preparedAt,
  };
}

/** A connected client whose host answers application commands from `answers`. */
async function connected(answers: Record<string, Record<string, unknown>>) {
  let emit: (message: ShellMessage) => void = () => undefined;
  const sent: ClientMessage[] = [];
  const transport: HostTransport = {
    async connect(onControl) {
      emit = onControl;
      onControl(reachedHost);
    },
    async send(message) {
      sent.push(message);
      if (message.kind === "session.open") {
        const { requestId, workspaceId, conversationMode = "native" } = message;
        queueMicrotask(() =>
          emit({
            kind: "session.opened",
            requestId,
            sessionId: `session-${workspaceId}`,
            workspaceId,
            conversationMode,
            channel: 1,
          }),
        );
        return;
      }
      if (message.kind !== "application.command") return;
      const result = answers[message.command];
      queueMicrotask(() =>
        emit(
          result === undefined
            ? {
                kind: "request.failed",
                requestId: message.requestId,
                code: "application_failed",
                parameters: {},
              }
            : { kind: "application.result", requestId: message.requestId, result },
        ),
      );
    },
    async input() {},
  };
  const client = new SessionHostClient(
    transport,
    () => 0 as unknown as ReturnType<typeof setTimeout>,
  );
  const commands = new SessionHostCommands(client);
  client.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { client, commands, sent, emit: (message: HostMessage) => emit(message) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A list cache in memory that records what was saved. */
function keptLists(initial: Lists | null = null): ListCache & { saved: Lists[] } {
  let kept = initial;
  const saved: Lists[] = [];
  return {
    saved,
    load: () => kept,
    save: (lists) => {
      saved.push(lists);
      kept = lists;
    },
  };
}

beforeEach(() => {
  useWorkspaceStore.setState({
    repositories: [],
    workspaces: [],
    statuses: {},
    selected: null,
    loaded: false,
    cached: false,
    painted: false,
    arrived: new Set(),
    listFailure: null,
  });
});

describe("workspace decisions", () => {
  it("groups by repository and keeps the core's order in each group", () => {
    // The core lists latest activity first; "a" was reopened since, so its launch is the newest,
    // and it keeps its place.
    const groups = groupByRepository(
      [
        workspace("c", "web", "2026-11-23T03:00:00Z"),
        workspace("b", "api", "2026-11-23T02:00:00Z"),
        workspace("a", "web", "2026-11-23T04:00:00Z"),
      ],
      (item) => item.repositoryName,
    );
    expect(
      groups.map((group) => [group.repositoryName, group.items.map((item) => item.workspaceId)]),
    ).toEqual([
      ["api", ["b"]],
      ["web", ["c", "a"]],
    ]);
  });

  it("treats only workspaces new since an earlier list as arrivals", () => {
    const first = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    const next = [...first, workspace("b", "web", "2026-11-23T02:00:00Z")];
    expect([...arrivals(null, next)]).toEqual([]);
    expect([...arrivals(first, next)]).toEqual(["b"]);
    expect([...arrivals(next, next)]).toEqual([]);
  });

  it("colors only working and needs-you, and notifies only for what the user does not watch", () => {
    expect(
      ["starting", "working", "needs_user", "idle", "ended"].map((status) =>
        visibleStatus(status as never),
      ),
    ).toEqual(["working", "working", "needsYou", null, null]);
    expect(notificationFor("working", "needs_user", false)).toBe("needsYou");
    expect(notificationFor("working", "idle", false)).toBe("finished");
    expect(notificationFor("working", "idle", true)).toBeNull();
    expect(notificationFor(undefined, "needs_user", false)).toBeNull();
    expect(notificationFor("idle", "ended", false)).toBeNull();
  });
});

describe("application commands", () => {
  it("answers by request ID and turns request.failed into a RequestFailure", async () => {
    const host = await connected({ "workspace.list": { workspaces: [] } });
    await expect(host.commands.run("workspace.list")).resolves.toEqual({ workspaces: [] });
    await expect(host.commands.run("workspace.start")).rejects.toEqual(
      new RequestFailure("application_failed"),
    );
  });
});

describe("the workspace binding", () => {
  it("loads the lists, watches every session, and notifies for an unwatched workspace", async () => {
    const listed = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    const host = await connected({
      "workspace.list": { workspaces: listed },
      "repository.list": { repositories: [{ projectId: "prj_1", name: "web" }] },
    });
    const notified: string[] = [];
    const unbind = bindWorkspaces({
      client: host.client,
      commands: host.commands,
      lists: keptLists(),
      notifier: { notify: (title, body) => notified.push(`${title}: ${body}`) },
      text: (kind, title) => ({ title, body: kind }),
      isFocused: () => true,
    });
    onTestFinished(unbind);
    await flush();
    expect(host.sent.some((message) => message.kind === "sessions.watch")).toBe(true);
    expect(useWorkspaceStore.getState().workspaces).toEqual(listed);
    expect(useWorkspaceStore.getState().repositories).toEqual([
      { projectId: "prj_1", name: "web" },
    ]);

    const status = (value: "working" | "idle", sequence: number) =>
      host.emit({ kind: "session.status", sessionId: "session-a", sequence, status: value });
    status("working", 1);
    status("idle", 2);
    expect(notified).toEqual(["Title a: finished"]);
    useWorkspaceStore.getState().select("a");
    status("working", 3);
    status("idle", 4);
    expect(notified).toHaveLength(1);
    expect(useWorkspaceStore.getState().statuses).toEqual({ "session-a": "idle" });
  });
});

describe("lists that change outside the app", () => {
  const repositories = [{ projectId: "prj_1", name: "web" }];
  const changed = (list: string): HostMessage => ({
    kind: "notice",
    code: "lists_changed",
    parameters: { list },
  });
  const lists = (host: { sent: ClientMessage[] }) =>
    host.sent.filter(
      (message) => message.kind === "application.command" && message.command === "workspace.list",
    ).length;
  let unbind: () => void = () => undefined;
  function bind(host: Awaited<ReturnType<typeof connected>>) {
    unbind = bindWorkspaces({
      client: host.client,
      commands: host.commands,
      lists: keptLists(),
      notifier: { notify: () => undefined },
      text: (kind, title) => ({ title, body: kind }),
      isFocused: () => true,
    });
  }
  afterEach(() => unbind());

  it("drops a conversation the CLI retired, without a restart", async () => {
    // On 2026-11-30 `lervo workspace retire` removed four sub-conversations, and the sidebar
    // listed them until something else reloaded it.
    const [kept, retired] = [
      workspace("a", "web", "2026-11-23T01:00:00Z"),
      workspace("b", "web", "2026-11-23T02:00:00Z"),
    ];
    const answers: Record<string, Record<string, unknown>> = {
      "workspace.list": { workspaces: [retired, kept] },
      "repository.list": { repositories },
    };
    const host = await connected(answers);
    bind(host);
    await flush();
    expect(useWorkspaceStore.getState().workspaces).toEqual([retired, kept]);
    notePainted();

    answers["workspace.list"] = { workspaces: [kept] };
    host.emit(changed("workspaces"));
    await flush();
    expect(useWorkspaceStore.getState().workspaces).toEqual([kept]);

    // A conversation another session started appears the same way, and it arrives.
    const begun = workspace("c", "web", "2026-11-23T03:00:00Z");
    answers["workspace.list"] = { workspaces: [begun, kept] };
    host.emit(changed("workspaces"));
    await flush();
    expect(useWorkspaceStore.getState().workspaces).toEqual([begun, kept]);
    expect([...useWorkspaceStore.getState().arrived]).toEqual(["c"]);
  });

  it("leaves the lists alone when another list changed", async () => {
    const host = await connected({
      "workspace.list": { workspaces: [] },
      "repository.list": { repositories },
    });
    bind(host);
    await flush();
    host.emit(changed("agents"));
    host.emit({ kind: "notice", code: "core_outdated", parameters: { outdated: true } });
    await flush();
    expect(lists(host)).toBe(1);
  });

  it("loads twice for a burst of changes, never once per change", async () => {
    const host = await connected({
      "workspace.list": { workspaces: [] },
      "repository.list": { repositories },
    });
    bind(host);
    await flush();
    expect(lists(host)).toBe(1);
    for (let change = 0; change < 50; change += 1) host.emit(changed("workspaces"));
    await flush();
    await flush();
    // One load starts with the first change; one more covers every change after it began.
    expect(lists(host)).toBe(3);
    host.emit(changed("workspaces"));
    await flush();
    expect(lists(host)).toBe(4);
  });

  it("loads a failed list again once the session host says the core answers", async () => {
    // On 2026-11-30 the first list after a session host restart failed while the resident core
    // was starting, and the sidebar kept that failure. The session host now asks the core again
    // by itself and says every list changed once it answers.
    const answers: Record<string, Record<string, unknown>> = {};
    const host = await connected(answers);
    bind(host);
    await flush();
    expect(useWorkspaceStore.getState()).toMatchObject({
      loaded: false,
      listFailure: "application_failed",
    });
    // Nothing is asked again while nothing changes: no timer runs.
    await flush();
    expect(lists(host)).toBe(1);

    const listed = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    answers["workspace.list"] = { workspaces: listed };
    answers["repository.list"] = { repositories };
    host.emit(changed("workspaces"));
    await flush();
    expect(useWorkspaceStore.getState()).toMatchObject({
      workspaces: listed,
      loaded: true,
      listFailure: null,
    });
    expect(lists(host)).toBe(2);
  });

  it("asks nothing after it is unbound", async () => {
    const host = await connected({
      "workspace.list": { workspaces: [] },
      "repository.list": { repositories },
    });
    bind(host);
    await flush();
    unbind();
    host.emit(changed("workspaces"));
    await flush();
    expect(lists(host)).toBe(1);
  });
});

describe("reloading the lists", () => {
  it("keeps the last lists and records the failure when the core cannot answer", async () => {
    const host = await connected({});
    const kept = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    useWorkspaceStore.setState({ workspaces: kept, listFailure: null });
    await expect(reloadWorkspaces(host.commands)).rejects.toEqual(
      new RequestFailure("application_failed"),
    );
    expect(useWorkspaceStore.getState().workspaces).toEqual(kept);
    expect(useWorkspaceStore.getState().listFailure).toBe("application_failed");
  });

  it("forgets an arrival once its entrance has played, so a row mounted again stays still", async () => {
    vi.useFakeTimers();
    try {
      let listed = [workspace("a", "web", "2026-11-23T01:00:00Z")];
      const commands = {
        run: (name: string) =>
          Promise.resolve(
            name === "workspace.list" ? { workspaces: listed, commands: [] } : { repositories: [] },
          ),
      } as unknown as ApplicationCommands;
      await reloadWorkspaces(commands);
      notePainted();
      listed = [workspace("b", "web", "2026-11-23T02:00:00Z"), ...listed];
      await reloadWorkspaces(commands);
      expect([...useWorkspaceStore.getState().arrived]).toEqual(["b"]);
      vi.advanceTimersByTime(ARRIVAL_MS - 1);
      expect([...useWorkspaceStore.getState().arrived]).toEqual(["b"]);
      vi.advanceTimersByTime(1);
      expect(useWorkspaceStore.getState().arrived.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the lists kept from the last launch", () => {
  const repositories = [{ projectId: "prj_1", name: "web" }];

  it("keep nothing of what agents wait for, which may be over by the next launch", async () => {
    const session = { agentId: "agt_eren", sessionId: "session-a", access: "write" as const };
    const wait = {
      itemId: "pli_1",
      title: "Run the checks",
      on: "run" as const,
      since: "2026-12-29T09:00:00.000Z",
      until: "2026-12-29T21:00:00.000Z",
    };
    const listed = (sessions: Workspace["sessions"]) => [
      { ...workspace("a", "web", "2026-12-29T01:00:00Z"), sessions },
    ];
    const host = await connected({
      "workspace.list": { workspaces: listed([{ ...session, waits: [wait] }]) },
      "repository.list": { repositories },
    });
    const cache = keptLists();
    await reloadWorkspaces(host.commands, cache);
    expect(useWorkspaceStore.getState().workspaces[0]?.sessions?.[0]?.waits).toEqual([wait]);
    expect(cache.saved).toEqual([{ workspaces: listed([session]), repositories }]);
  });

  describe("while a core that just started has not read what agents wait for (pli_93691775)", () => {
    const eren = { agentId: "agt_eren", sessionId: "session-a", access: "write" as const };
    const bora = { agentId: "agt_bora", sessionId: "session-b", access: "read" as const };
    const waitFrom = (itemId: string, until: string) => ({
      itemId,
      title: "Run the checks",
      on: "run" as const,
      since: "2026-12-29T09:00:00.000Z",
      until,
    });
    const first = waitFrom("pli_1", "2026-12-29T11:00:00.000Z");
    const second = waitFrom("pli_2", "2026-12-29T21:00:00.000Z");
    const cache = keptLists();
    const load = async (sessions: Workspace["sessions"]) => {
      const workspaces = [{ ...workspace("a", "web", "2026-12-29T01:00:00Z"), sessions }];
      const run = async (command: string) =>
        command === "workspace.list" ? { workspaces } : { repositories };
      await reloadWorkspaces({ run } as unknown as ApplicationCommands, cache);
      return shown();
    };
    const shown = () =>
      useWorkspaceStore
        .getState()
        .workspaces[0]?.sessions?.map(({ waits }) => (waits ?? []).map(({ itemId }) => itemId));
    const unread = [eren, bora].map((session) => ({ ...session, waitsUnread: true as const }));
    /** Follows the lists as the app does, over a host that is not reached. */
    const follows = () =>
      bindWorkspaces({
        client: {
          connection: "connecting",
          onState: () => () => undefined,
          onMessage: () => () => undefined,
        } as unknown as Parameters<typeof bindWorkspaces>[0]["client"],
        commands: {} as ApplicationCommands,
        lists: cache,
        notifier: { notify: () => undefined } as never,
        text: () => ({ title: "", body: "" }),
        isFocused: () => true,
      });

    beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-29T10:00:00.000Z") }));
    afterEach(() => vi.useRealTimers());

    it("holds each agent's own waits until the core has read them, and keeps none", async () => {
      expect(await load(unread)).toEqual([[], []]);
      expect(await load([eren, { ...bora, waits: [first] }])).toEqual([[], ["pli_1"]]);
      expect(await load(unread)).toEqual([[], ["pli_1"]]);
      expect(await load(unread)).toEqual([[], ["pli_1"]]);
      expect(cache.saved.at(-1)?.workspaces[0]?.sessions).toEqual([eren, bora]);
      expect(await load([eren, bora])).toEqual([[], []]);
    });

    it("lets each go as its time passes, though no list comes, and none comes back", async () => {
      const unbind = follows();
      await load([{ ...eren, waits: [first, second] }, bora]);
      await load(unread);
      await vi.advanceTimersByTimeAsync(3_600_000 - 1);
      expect(shown()).toEqual([["pli_1", "pli_2"], []]);
      await vi.advanceTimersByTimeAsync(2);
      expect(shown()).toEqual([["pli_2"], []]);
      expect(await load(unread)).toEqual([["pli_2"], []]);
      await vi.advanceTimersByTimeAsync(36_000_000);
      expect(shown()).toEqual([[], []]);
      expect(vi.getTimerCount()).toBe(0);
      unbind();
    });

    it("holds them for no session the core did read, beside one it did not", async () => {
      await load([
        { ...eren, waits: [first] },
        { ...bora, waits: [second] },
      ]);
      expect(await load([eren, { ...bora, waitsUnread: true }])).toEqual([[], ["pli_2"]]);
    });

    it("sets no timer past what a browser keeps, for a wait that ends in a month", async () => {
      const unbind = follows();
      const month = 30 * 86_400_000;
      const until = new Date(Date.now() + month).toISOString();
      await load([{ ...eren, waits: [waitFrom("pli_3", until)] }, bora]);
      await load(unread);
      const changed = vi.fn();
      const unsubscribe = useWorkspaceStore.subscribe(changed);
      // A longer timer runs at once.
      await vi.advanceTimersByTimeAsync(5);
      expect(changed).not.toHaveBeenCalled();
      unsubscribe();
      await vi.advanceTimersByTimeAsync(month);
      expect(shown()).toEqual([[], []]);
      unbind();
    });

    it("leaves no timer behind when it stops", async () => {
      const unbind = follows();
      await load([{ ...eren, waits: [first] }, bora]);
      await load(unread);
      expect(vi.getTimerCount()).toBe(1);
      unbind();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("on screen, move only by what the core's answer changes", async () => {
    const stays = workspace("a", "web", "2026-11-23T01:00:00Z");
    const gone = workspace("gone", "web", "2026-11-22T01:00:00Z");
    const cache = keptLists({ workspaces: [stays, gone], repositories });
    restoreWorkspaces(cache);
    notePainted();
    const host = await connected({
      "workspace.list": { workspaces: [workspace("b", "web", "2026-11-24T01:00:00Z"), stays] },
      "repository.list": { repositories },
    });
    await reloadWorkspaces(host.commands, cache);
    expect([...useWorkspaceStore.getState().arrived]).toEqual(["b"]);
  });

  it("not on screen yet, give way to the core's answer, which is kept and arrives nothing", async () => {
    const kept = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    const cache = keptLists({ workspaces: kept, repositories });
    restoreWorkspaces(cache);
    expect(useWorkspaceStore.getState()).toMatchObject({
      workspaces: kept,
      repositories,
      cached: true,
      loaded: false,
    });

    const answered = [workspace("b", "web", "2026-11-24T01:00:00Z"), ...kept];
    const host = await connected({
      "workspace.list": { workspaces: answered },
      "repository.list": { repositories },
    });
    await reloadWorkspaces(host.commands, cache);
    const store = useWorkspaceStore.getState();
    expect(store).toMatchObject({ workspaces: answered, cached: false, loaded: true });
    // Nobody saw the list without "b", so it stands from the first frame.
    expect(store.arrived.size).toBe(0);
    expect(cache.saved).toEqual([{ workspaces: answered, repositories }]);
  });

  it("never replace lists the core already answered, and show nothing when none are kept", () => {
    const answered = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    useWorkspaceStore.setState({ workspaces: answered, loaded: true });
    restoreWorkspaces(keptLists({ workspaces: [], repositories: [] }));
    expect(useWorkspaceStore.getState()).toMatchObject({ workspaces: answered, cached: false });
    useWorkspaceStore.setState({ workspaces: [], loaded: false });
    restoreWorkspaces(keptLists(null));
    expect(useWorkspaceStore.getState()).toMatchObject({ workspaces: [], cached: false });
  });

  it("stay with the failure when the core cannot answer", async () => {
    const kept = [workspace("a", "web", "2026-11-23T01:00:00Z")];
    const cache = keptLists({ workspaces: kept, repositories });
    restoreWorkspaces(cache);
    const host = await connected({});
    await expect(reloadWorkspaces(host.commands, cache)).rejects.toBeInstanceOf(RequestFailure);
    expect(useWorkspaceStore.getState()).toMatchObject({
      workspaces: kept,
      cached: true,
      listFailure: "application_failed",
    });
    expect(cache.saved).toEqual([]);
  });
});

describe("selecting a workspace", () => {
  it("changes nothing when the workspace is already selected", () => {
    useWorkspaceStore.setState({ selected: "wks_1" });
    let notified = 0;
    const unsubscribe = useWorkspaceStore.subscribe(() => (notified += 1));
    useWorkspaceStore.getState().select("wks_1");
    expect(notified).toBe(0);
    useWorkspaceStore.getState().select("wks_2");
    expect(notified).toBe(1);
    unsubscribe();
  });
});

describe("what a session's turn does", () => {
  let unbind: () => void = () => undefined;
  afterEach(() => unbind());

  it("keeps the activity a status carries, and drops it with a status that carries none", async () => {
    const host = await connected({
      "workspace.list": { workspaces: [workspace("a", "web", "2026-11-23T01:00:00Z")] },
      "repository.list": { repositories: [{ projectId: "prj_1", name: "web" }] },
    });
    unbind = bindWorkspaces({
      client: host.client,
      commands: host.commands,
      lists: keptLists(),
      notifier: { notify: () => undefined },
      text: (kind, title) => ({ title, body: kind }),
      isFocused: () => true,
    });
    await flush();
    const status = (sequence: number, extra: object = {}): HostMessage =>
      ({
        kind: "session.status",
        sessionId: "ses_a",
        sequence,
        status: "working",
        ...extra,
      }) as HostMessage;
    const activities = () => useWorkspaceStore.getState().activities;

    host.emit(status(1, { activity: { state: "retrying", attempt: 2, maxAttempts: 10 } }));
    expect(activities()).toEqual({ ses_a: { state: "retrying", attempt: 2, maxAttempts: 10 } });
    // The same status again changes nothing, so it tells no view.
    const kept = activities();
    const told = vi.fn();
    const quiet = useWorkspaceStore.subscribe(told);
    host.emit(status(2, { activity: { state: "retrying", attempt: 2, maxAttempts: 10 } }));
    quiet();
    expect(told).not.toHaveBeenCalled();
    expect(activities()).toBe(kept);
    // Another activity leaves the statuses as they are, for the views that read those alone.
    const { statuses } = useWorkspaceStore.getState();
    host.emit(status(2, { activity: { state: "thinking" } }));
    expect(activities()).toEqual({ ses_a: { state: "thinking" } });
    expect(useWorkspaceStore.getState().statuses).toBe(statuses);

    // A resting session's status carries none, and its last activity never shows.
    host.emit({ ...status(3), status: "idle" } as HostMessage);
    expect(activities()).toEqual({});
    const empty = activities();
    const backgrounds = () => useWorkspaceStore.getState().backgrounds;
    const tasks = [{ id: "b1", kind: "command", description: "Watch CI", startedAtMs: 1 }];
    host.emit({ ...status(5), status: "idle", background: { tasks } } as HostMessage);
    expect(backgrounds()).toEqual({ ses_a: { tasks } });
    // An empty list means the work ended, and a status without one means the session carries none.
    host.emit({ ...status(6), status: "idle", background: { tasks: [] } } as HostMessage);
    expect(backgrounds()).toEqual({});
    host.emit({ ...status(7), status: "idle", background: { tasks } } as HostMessage);
    host.emit({ ...status(8), status: "ended" } as HostMessage);
    expect(backgrounds()).toEqual({});
    host.emit({ ...status(4), status: "idle" } as HostMessage);
    expect(activities()).toBe(empty);
  });
});
