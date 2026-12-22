import type { HostMessage } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  keptNotice,
  restoreKeptChanges,
  restoreRetryable,
  useKeptChanges,
} from "../src/features/workspaces/model/kept-changes";
import { useLeftFolders } from "../src/features/workspaces/model/left-folders";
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
    const remove = async (paths: string[] | null, finished = false) => {
      useWorkspaceStore.setState({ workspaces: [workspace] });
      const leftWorktrees = paths?.map((path) => ({ workspaceId: "wsp_a", path }));
      await retireWorkspace({
        host: host("hangs").fake,
        lists,
        workspaceId: "wsp_a",
        finished,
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
    useWorkspaceStore.setState({ statuses: {} });
    const kept = { restore: "git …", workspaceId: "wsp_b", uncertain: false, failure: null };
    useKeptChanges.setState(kept);
    const input = { host: host("hangs").fake, lists, workspaceId: "wsp_a", finished: true };
    await retireWorkspace({ ...input, commands: commands(async () => ({})) });
    expect(useKeptChanges.getState()).toMatchObject(kept);
    // An answer that was lost says nothing about the person's own removal either.
    useWorkspaceStore.setState({ workspaces: [workspace] });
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
