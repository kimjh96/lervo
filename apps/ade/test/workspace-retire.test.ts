import type { HostMessage } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { keptNotice, useKeptChanges } from "../src/features/workspaces/model/kept-changes";
import {
  restoreKeptChanges,
  restoreRetryable,
} from "../src/features/workspaces/model/restore-changes";
import { unreadNotice, useLeftFolders } from "../src/features/workspaces/model/left-folders";
import { checkLeftFoldersAgain } from "../src/features/workspaces/model/read-left-folders";
import { retireWorkspace } from "../src/features/workspaces/model/retire";
import { useWorkspaceStore } from "../src/features/workspaces/model/store";
import type { Workspace } from "../src/features/workspaces/model/types";
import {
  type ApplicationCommands,
  type ListCache,
  RequestFailure,
  type SessionHost,
} from "../src/ports";

const workspace: Workspace = {
  workspaceId: "wsp_a",
  projectId: "prj_1",
  repositoryName: "web",
  branch: "lervo/fix-the-build-1a2b3c",
  title: "Fix the build",
  provider: "claude",
  conversationMode: "native",
  sessionId: "session-a",
  preparedAt: "2026-11-24T00:00:00Z",
};

const DONE_AT = "2026-11-24T01:00:00Z";
/** The same conversation as a sub-conversation whose work ended, which Lervo closes by itself. */
const ended: Workspace = { ...workspace, parentWorkspaceId: "wsp_parent", doneAt: DONE_AT };
/** What the person's removal asks for, or the one Lervo makes of the ended conversation. */
const asker = (byItself: boolean) => (byItself ? { finished: DONE_AT } : {});

/** A session host that answers `session.stop` as `stop` says and reports the session ended. */
function host(stop: "ends" | "not_found" | "hangs") {
  const listeners = new Set<(message: HostMessage) => void>();
  const posted: string[] = [];
  const fake: SessionHost = {
    connection: "connected",
    request: async () => {
      throw new Error("unused");
    },
    async post(message) {
      posted.push(message.kind);
      if (stop === "not_found") throw new RequestFailure("session_not_found");
      const stopped = message.kind === "session.stop" ? message.sessionId : "session-a";
      if (stop === "ends")
        queueMicrotask(() => {
          for (const listener of listeners)
            listener({
              kind: "session.status",
              sessionId: stopped,
              sequence: 9,
              status: "ended",
            });
        });
    },
    send: async () => undefined,
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: () => () => undefined,
  };
  return { fake, posted, listeners };
}

/** Commands that answer retire with `retire`, and the lists the core lists afterwards. */
function commands(retire: () => Promise<object>): ApplicationCommands & { ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    async run(command) {
      ran.push(command);
      if (command === "workspace.retire") return (await retire()) as never;
      if (command === "workspace.list") return { workspaces: [], commands: [] } as never;
      return { repositories: [] } as never;
    },
  };
}

const lists: ListCache = { load: () => null, save: () => undefined };

beforeEach(() => {
  useWorkspaceStore.setState({
    workspaces: [workspace],
    repositories: [],
    statuses: { "session-a": "idle" },
    selected: "wsp_a",
    loaded: true,
  });
});

describe("retiring a workspace from the interface", () => {
  it("stops the running session, waits for its end, removes the workspace, and leaves it", async () => {
    const session = host("ends");
    const core = commands(async () => ({
      workspaceId: "wsp_a",
      worktree: "removed",
      branch: "deleted",
    }));
    const steps: string[] = [];
    await retireWorkspace({
      host: session.fake,
      commands: core,
      lists,
      workspaceId: "wsp_a",
      onStep: (step) => steps.push(step),
    });
    expect(steps).toEqual(["stopping", "removing"]);
    expect(session.posted).toEqual(["session.stop"]);
    expect(core.ran).toEqual(["workspace.retire", "workspace.list", "repository.list"]);
    expect(useWorkspaceStore.getState()).toMatchObject({ selected: null, workspaces: [] });
    expect(session.listeners.size).toBe(0);
  });

  it("stops every agent's session in the conversation, not only the lead's", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          ...workspace,
          sessions: [
            { agentId: "agt_lead", sessionId: "session-a", access: "write" },
            { agentId: "agt_joined", sessionId: "session-b", access: "read" },
          ],
        },
      ],
      statuses: { "session-a": "idle", "session-b": "working" },
    });
    const session = host("ends");
    const core = commands(async () => ({ workspaceId: "wsp_a", worktree: "removed" }));
    await retireWorkspace({ host: session.fake, commands: core, lists, workspaceId: "wsp_a" });
    expect(session.posted).toEqual(["session.stop", "session.stop"]);
    expect(core.ran[0]).toBe("workspace.retire");
  });

  it("removes at once when no session runs, or the session host no longer has it", async () => {
    useWorkspaceStore.setState({ statuses: {} });
    const idle = host("hangs");
    await retireWorkspace({
      host: idle.fake,
      commands: commands(async () => ({})),
      lists,
      workspaceId: "wsp_a",
    });
    expect(idle.posted).toEqual([]);
    useWorkspaceStore.setState({ workspaces: [workspace], statuses: { "session-a": "working" } });
    const gone = host("not_found");
    await retireWorkspace({
      host: gone.fake,
      commands: commands(async () => ({})),
      lists,
      workspaceId: "wsp_a",
    });
    expect(gone.posted).toEqual(["session.stop"]);
    expect(gone.listeners.size).toBe(0);
  });

  it("passes on the core's refusal and keeps the workspace selected", async () => {
    useWorkspaceStore.setState({ statuses: {} });
    const refusal = new RequestFailure("application_failed", { coreCode: "workspace_has_changes" });
    const core = commands(async () => {
      throw refusal;
    });
    await expect(
      retireWorkspace({ host: host("hangs").fake, commands: core, lists, workspaceId: "wsp_a" }),
    ).rejects.toBe(refusal);
    expect(useWorkspaceStore.getState().selected).toBe("wsp_a");
  });

  it("asks the core to remove it with its changes only when the owner chose that", async () => {
    useWorkspaceStore.setState({ statuses: {} });
    const sent: Record<string, unknown>[] = [];
    const core: ApplicationCommands = {
      async run(command, arguments_) {
        if (command === "workspace.retire") sent.push(arguments_ as Record<string, unknown>);
        if (command === "workspace.list") return { workspaces: [], commands: [] } as never;
        return { repositories: [] } as never;
      },
    };
    const input = { host: host("hangs").fake, commands: core, lists, workspaceId: "wsp_a" };
    await retireWorkspace(input);
    useWorkspaceStore.setState({ workspaces: [workspace], selected: "wsp_a" });
    await retireWorkspace({ ...input, discardChanges: true });
    expect(sent).toEqual([
      { workspaceId: "wsp_a" },
      { workspaceId: "wsp_a", discardChanges: true },
    ]);
  });

  it("keeps the restore command of changes the core kept, until the next removal", async () => {
    useWorkspaceStore.setState({ statuses: {} });
    const restore = "git -C '/repo' worktree add --detach '/wt' refs/lervo/retired-changes/wsp_a";
    const answer = (keptChanges?: object) =>
      commands(async () => ({
        workspaceId: "wsp_a",
        worktree: "removed",
        branch: "kept",
        ...(keptChanges === undefined ? {} : { keptChanges }),
      }));
    const input = { host: host("hangs").fake, lists, workspaceId: "wsp_a", discardChanges: true };
    await retireWorkspace({
      ...input,
      commands: answer({ ref: "refs/lervo/retired-changes/wsp_a", restore }),
    });
    expect(useKeptChanges.getState().restore).toBe(restore);
    expect(useKeptChanges.getState().workspaceId).toBe("wsp_a");
    useWorkspaceStore.setState({ workspaces: [workspace], selected: "wsp_a" });
    await retireWorkspace({ ...input, commands: answer() });
    expect(useKeptChanges.getState().restore).toBeNull();
    expect(useKeptChanges.getState().workspaceId).toBeNull();
  });

  it("names each folder a removal left once, until the person dismisses them", async () => {
    useWorkspaceStore.setState({ statuses: {} });
    useLeftFolders.setState({ paths: [] });
    const remove = async (paths: string[] | null, byItself = false) => {
      useWorkspaceStore.setState({ workspaces: [ended], selected: null });
      const leftWorktrees = paths?.map((path) => ({ workspaceId: "wsp_a", path }));
      await retireWorkspace({
        host: host("hangs").fake,
        lists,
        workspaceId: "wsp_a",
        ...asker(byItself),
        commands: commands(async () => ({
          workspaceId: "wsp_a",
          ...(leftWorktrees === undefined ? {} : { leftWorktrees }),
        })),
      });
    };
    await remove(["/old/web-fix"]);
    await remove(null);
    // A later removal adds to the earlier ones, and names again none that is named.
    await remove(["/old/web-docs"], true);
    await remove(["/old/web-fix"]);
    expect(useLeftFolders.getState().paths).toEqual(["/old/web-fix", "/old/web-docs"]);
    useLeftFolders.getState().dismiss();
    expect(useLeftFolders.getState().paths).toEqual([]);
  });

  it("keeps the last removal's changes on offer while Lervo closes a finished one", async () => {
    useWorkspaceStore.setState({ workspaces: [ended], statuses: {}, selected: null });
    const kept = { restore: "git …", workspaceId: "wsp_b", uncertain: false, failure: null };
    useKeptChanges.setState(kept);
    const input = { host: host("hangs").fake, lists, workspaceId: "wsp_a", finished: DONE_AT };
    await retireWorkspace({ ...input, commands: commands(async () => ({})) });
    expect(useKeptChanges.getState()).toMatchObject(kept);
    // An answer that was lost says nothing about the person's own removal either.
    useWorkspaceStore.setState({ workspaces: [ended] });
    const lost = () => Promise.reject(new RequestFailure("application_timeout"));
    await retireWorkspace({ ...input, commands: commands(lost) });
    expect(useKeptChanges.getState()).toMatchObject(kept);
  });

  it("restores kept changes as a new workspace and opens it, or keeps the core's code", async () => {
    const kept = { restore: "git …", workspaceId: "wsp_a", restoring: false, failure: null };
    const ran: { command: string; arguments: unknown }[] = [];
    // What the notice holds while the workspaces reload: it must not clear before the new
    // workspace is selected, or the start screen shows empty in between.
    const duringReload: { restore: string | null; restoring: boolean }[] = [];
    const restoring = (answer: () => Promise<object>): ApplicationCommands => ({
      async run(command, arguments_) {
        ran.push({ command, arguments: arguments_ });
        if (command === "workspace.restore") return (await answer()) as never;
        const { restore, restoring } = useKeptChanges.getState();
        duringReload.push({ restore, restoring });
        return { workspaces: [], commands: [] } as never;
      },
    });
    useKeptChanges.setState(kept);
    await restoreKeptChanges(
      restoring(async () => ({
        workspaceId: "wsp_b",
        sessionId: "session-b",
        provider: "claude",
        restoredFrom: "wsp_a",
      })),
      lists,
    );
    expect(ran[0]).toEqual({ command: "workspace.restore", arguments: { workspaceId: "wsp_a" } });
    expect(duringReload.length).toBeGreaterThan(0);
    expect(duringReload.every((state) => state.restore === "git …" && state.restoring)).toBe(true);
    expect(useWorkspaceStore.getState().selected).toBe("wsp_b");
    expect(useKeptChanges.getState()).toMatchObject({ restore: null, restoring: false });

    useKeptChanges.setState(kept);
    await restoreKeptChanges(
      restoring(() =>
        Promise.reject(
          new RequestFailure("application_failed", { coreCode: "retired_changes_missing" }),
        ),
      ),
      lists,
    );
    expect(useKeptChanges.getState()).toMatchObject({
      restore: "git …",
      restoring: false,
      failure: "retired_changes_missing",
    });
  });

  it("opens the restored workspace and names a reload that failed as the lists' own", async () => {
    useWorkspaceStore.setState({ listFailure: null, selected: null });
    useKeptChanges.setState({ restore: "git …", workspaceId: "wsp_a", restoring: false });
    await restoreKeptChanges(
      {
        async run(command) {
          if (command === "workspace.restore") return { workspaceId: "wsp_b" } as never;
          throw new RequestFailure("application_timeout");
        },
      },
      lists,
    );
    expect(useWorkspaceStore.getState()).toMatchObject({
      selected: "wsp_b",
      listFailure: "application_timeout",
    });
    expect(useKeptChanges.getState()).toMatchObject({ restore: null, failure: null });
    useWorkspaceStore.setState({ listFailure: null });
  });

  it("names a restore that failed in the app itself with its own code", async () => {
    useKeptChanges.setState({ restore: "git …", workspaceId: "wsp_a", restoring: false });
    await restoreKeptChanges({ run: () => Promise.reject(new Error("broken")) }, lists);
    expect(useKeptChanges.getState()).toMatchObject({
      restore: "git …",
      restoring: false,
      failure: "workspace_restore_failed",
    });
  });

  it("offers Restore again only after a refusal that trying again can fix", () => {
    expect(restoreRetryable("retired_changes_missing")).toBe(false);
    expect(restoreRetryable("workspace_not_retired")).toBe(false);
    expect(restoreRetryable("retired_changes_unreadable")).toBe(true);
    expect(restoreRetryable("git_failed")).toBe(true);
    expect(restoreRetryable("workspace_restore_failed")).toBe(true);
  });

  it("gives up with session_stop_timeout when the session never ends", async () => {
    vi.useFakeTimers();
    try {
      const session = host("hangs");
      const core = commands(async () => ({}));
      const retiring = retireWorkspace({
        host: session.fake,
        commands: core,
        lists,
        workspaceId: "wsp_a",
      });
      const outcome = expect(retiring).rejects.toMatchObject({ code: "session_stop_timeout" });
      await vi.advanceTimersByTimeAsync(15_000);
      await outcome;
      expect(core.ran).toEqual([]);
      expect(session.listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("removing a workspace while the core is slow (pli_fb018db9)", () => {
  it("counts it removed when the core did not answer but listed it gone afterwards", async () => {
    const core = commands(async () => {
      throw new RequestFailure("application_timeout");
    });
    await retireWorkspace({ host: host("ends").fake, commands: core, lists, workspaceId: "wsp_a" });
    expect(core.ran).toEqual(["workspace.retire", "workspace.list", "repository.list"]);
    expect(useWorkspaceStore.getState()).toMatchObject({ selected: null, workspaces: [] });
    // Whether it kept changes is not known, so Restore stays offered for the workspace (Orin).
    expect(useKeptChanges.getState()).toMatchObject({
      workspaceId: "wsp_a",
      uncertain: true,
      restore: null,
    });
  });

  it("fails with the core's code when the workspace is still listed, so it says why", async () => {
    const ran: string[] = [];
    const core: ApplicationCommands = {
      async run(command) {
        ran.push(command);
        if (command === "workspace.retire") throw new RequestFailure("application_timeout");
        if (command === "workspace.list") return { workspaces: [workspace], commands: [] } as never;
        return { repositories: [] } as never;
      },
    };
    await expect(
      retireWorkspace({ host: host("ends").fake, commands: core, lists, workspaceId: "wsp_a" }),
    ).rejects.toMatchObject({ code: "application_timeout" });
    expect(useWorkspaceStore.getState().workspaces).toHaveLength(1);
  });

  it("passes on a refusal at once, without asking for the list again", async () => {
    const core = commands(async () => {
      throw new RequestFailure("application_failed", { coreCode: "workspace_in_use" });
    });
    await expect(
      retireWorkspace({ host: host("ends").fake, commands: core, lists, workspaceId: "wsp_a" }),
    ).rejects.toMatchObject({ code: "application_failed" });
    expect(core.ran).toEqual(["workspace.retire"]);
  });
});

describe("the folders of a removal whose answer names none (ADR-0884)", () => {
  const refused = (coreCode: string) => new RequestFailure("application_failed", { coreCode });
  const left = { leftWorktrees: [{ workspaceId: "wsp_a", path: "/old/web-fix" }] };
  /** A core that ends the removal in `retire`, lists `listed` after it, and answers the read. */
  const core = (
    retire: RequestFailure,
    read: () => Promise<object>,
    listed: Workspace[] = [],
  ): ApplicationCommands & { ran: string[] } => {
    const ran: string[] = [];
    return {
      ran,
      async run(command) {
        ran.push(command);
        if (command === "workspace.retire") throw retire;
        if (command === "workspace.left") return (await read()) as never;
        if (command === "workspace.list")
          return { workspaces: listed, commands: ["workspace.left"] } as never;
        return { repositories: [] } as never;
      },
    };
  };
  const remove = async (commands: ApplicationCommands, byItself = false) => {
    const input = { host: host("hangs").fake, commands, lists, workspaceId: "wsp_a" };
    await retireWorkspace({ ...input, ...asker(byItself) }).catch(() => undefined);
    // The read is not waited for.
    await vi.waitFor(() => {
      const { paths, unread } = useLeftFolders.getState();
      expect(paths.length + unread.length).toBeGreaterThan(0);
    });
    return useLeftFolders.getState();
  };
  beforeEach(() => {
    useWorkspaceStore.setState({ statuses: {}, advertisedCommands: ["workspace.left"] });
    useLeftFolders.setState({ paths: [], unread: [], checking: false });
  });

  it.each([
    ["a lost answer", new RequestFailure("application_timeout"), []],
    ["an unreachable core", new RequestFailure("application_unavailable"), []],
    ["a lost answer while still listed", new RequestFailure("application_timeout"), [workspace]],
    ["work not handed on", refused("work_not_handed_on"), []],
    ["a removal that stopped partway", refused("workspace_partly_removed"), [workspace]],
  ])("are read from the core after %s, whoever asked for the removal", async (_, end, listed) => {
    for (const byItself of [false, true]) {
      useWorkspaceStore.setState({ workspaces: [ended], selected: null });
      useLeftFolders.setState({ paths: [], unread: [] });
      const state = await remove(
        core(end, async () => left, listed),
        byItself,
      );
      expect(state).toMatchObject({ paths: ["/old/web-fix"], unread: [] });
    }
  });

  it("are not asked for after a refusal that removed nothing", async () => {
    const commands = core(refused("workspace_has_changes"), async () => left);
    const input = { host: host("hangs").fake, commands, lists, workspaceId: "wsp_a" };
    await expect(retireWorkspace(input)).rejects.toThrow();
    expect(commands.ran).toEqual(["workspace.retire"]);
    expect(useLeftFolders.getState()).toMatchObject({ paths: [], unread: [] });
  });

  it("are unknown, with the code, when the read fails or the core has no such command", async () => {
    const fails = core(refused("work_not_handed_on"), async () => {
      throw refused("workspace_not_found");
    });
    expect((await remove(fails)).unread).toEqual([
      { workspaceId: "wsp_a", code: "workspace_not_found" },
    ]);
    useLeftFolders.setState({ unread: [] });
    useWorkspaceStore.setState({ workspaces: [workspace], advertisedCommands: [] });
    const old = core(refused("work_not_handed_on"), async () => left);
    expect((await remove(old)).unread).toEqual([
      { workspaceId: "wsp_a", code: "command_unsupported" },
    ]);
    expect(old.ran).not.toContain("workspace.left");
  });

  it("are read once more on Check again, and only where that can answer", async () => {
    useLeftFolders.setState({
      unread: [
        { workspaceId: "wsp_gone", code: "workspace_not_found" },
        { workspaceId: "wsp_a", code: "application_timeout" },
      ],
    });
    const asked: unknown[] = [];
    const commands: ApplicationCommands = {
      async run(_, arguments_) {
        asked.push(arguments_);
        expect(useLeftFolders.getState().checking).toBe(true);
        return left as never;
      },
    };
    await Promise.all([checkLeftFoldersAgain(commands), checkLeftFoldersAgain(commands)]);
    expect(asked).toEqual([{ workspaceId: "wsp_a" }]);
    expect(useLeftFolders.getState()).toMatchObject({
      paths: ["/old/web-fix"],
      unread: [{ workspaceId: "wsp_gone", code: "workspace_not_found" }],
      checking: false,
    });
  });

  it("stop being unknown once a later removal of the same workspace names them", async () => {
    useLeftFolders.setState({ unread: [{ workspaceId: "wsp_a", code: "application_timeout" }] });
    const input = { host: host("hangs").fake, lists, workspaceId: "wsp_a" };
    await retireWorkspace({ ...input, commands: commands(async () => ({})) });
    expect(useLeftFolders.getState()).toMatchObject({ paths: [], unread: [] });
  });

  it("offer Check again only when asking again can answer, and name that code", () => {
    const gone = { workspaceId: "wsp_b", code: "workspace_not_found" };
    const late = { workspaceId: "wsp_a", code: "application_timeout" };
    expect(unreadNotice([])).toBeNull();
    expect(unreadNotice([gone])).toEqual({ code: "workspace_not_found", retries: false });
    expect(unreadNotice([gone, late])).toEqual({ code: "application_timeout", retries: true });
    expect(unreadNotice([{ ...gone, code: "command_unsupported" }])?.retries).toBe(false);
    expect(unreadNotice([{ ...gone, code: "workspace_members_unknown" }])?.retries).toBe(false);
    expect(unreadNotice([{ ...gone, code: "worktrees_unreadable" }])?.retries).toBe(true);
  });

  it("keep what is unknown of an earlier removal when a later one cannot be read either", async () => {
    const earlier = { workspaceId: "wsp_b", code: "worktrees_unreadable" };
    useLeftFolders.setState({ unread: [earlier] });
    const fails = core(refused("work_not_handed_on"), async () => {
      throw refused("workspace_members_unknown");
    });
    useWorkspaceStore.setState({ workspaces: [workspace] });
    const input = { host: host("hangs").fake, commands: fails, lists, workspaceId: "wsp_a" };
    await expect(retireWorkspace(input)).rejects.toThrow();
    const later = { workspaceId: "wsp_a", code: "workspace_members_unknown" };
    await vi.waitFor(() => expect(useLeftFolders.getState().unread).toEqual([earlier, later]));
    // Dismiss takes what the notice said; the other reason was not shown yet, so it comes next.
    useLeftFolders.getState().dismissUnread();
    expect(useLeftFolders.getState().unread).toEqual([later]);
    useLeftFolders.getState().dismissUnread();
    expect(useLeftFolders.getState().unread).toEqual([]);
  });
});

describe("the kept changes' notice after a removal (pli_fb018db9)", () => {
  it("says the changes are kept, or may be when the removal's answer was lost", () => {
    expect(keptNotice({ restore: null, uncertain: false, failure: null })).toBeNull();
    expect(keptNotice({ restore: "git worktree add", uncertain: false, failure: null })).toEqual({
      sentence: "kept",
      copies: true,
    });
    expect(keptNotice({ restore: null, uncertain: true, failure: null })).toEqual({
      sentence: "maybe",
      copies: false,
    });
  });

  it("says nothing was kept when Restore finds no copy after a lost answer", () => {
    expect(
      keptNotice({ restore: null, uncertain: true, failure: "retired_changes_missing" }),
    ).toEqual({ sentence: "none", copies: false });
    expect(
      keptNotice({ restore: "git", uncertain: false, failure: "retired_changes_missing" }),
    ).toEqual({ sentence: "missing", copies: true });
    expect(keptNotice({ restore: "git", uncertain: false, failure: "git_failed" })).toEqual({
      sentence: "failed",
      copies: true,
    });
  });
});
