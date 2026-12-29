import type { HostMessage } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Workspace } from "../src/features/workspaces/model/types";

// A finished sub-conversation closes by itself. Whatever happens between the moment its work ended
// and the moment it is stopped and removed (the closing code still loads, a retry waits), it closes
// only while it is still finished: not opened by the person and not working again.

const CHUNK = "../src/features/workspaces/model/retire";
const DONE_AT = "2026-11-24T01:00:00Z";
/** Longer than the wait between two tries of a close refused while processes leave. */
const PAST_RETRY_MS = 10_500;

const child: Workspace = {
  workspaceId: "wsp_child",
  projectId: "prj_1",
  repositoryName: "web",
  branch: "lervo/fix-the-build-1a2b3c",
  title: "Fix the build",
  provider: "claude",
  conversationMode: "native",
  sessionId: "session-child",
  preparedAt: "2026-11-24T00:00:00Z",
  parentWorkspaceId: "wsp_parent",
  doneAt: DONE_AT,
};

type Chunk = "plain" | "late" | "cut";
type Removal = () => unknown;

/** Mounts the hook over a store with the finished sub-conversation, and hears what it asks for. */
async function mounted(chunk: Chunk = "plain", removal: Removal = () => undefined) {
  let open = () => undefined as void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  if (chunk === "cut")
    vi.doMock(CHUNK, () => {
      throw new Error("cut off");
    });
  if (chunk === "late")
    vi.doMock(CHUNK, async (actual) => {
      await gate;
      return actual<object>();
    });
  let effects: (() => void)[] = [];
  const refs: { current: unknown }[] = [];
  let ref = 0;
  vi.doMock("react", async (actual) => ({
    ...(await actual<object>()),
    useEffect: (effect: () => void) => effects.push(effect),
    // The one hook's refs keep their value from one draw to the next, as in a mounted component.
    useRef: (value: unknown) => (refs[ref++] ??= { current: value }),
  }));
  const { useClosesFinishedSubConversations } =
    await import("../src/features/workspaces/model/finished");
  const { useWorkspaceStore } = await import("../src/features/workspaces/model/store");
  const { useUnclosed } = await import("../src/features/workspaces/model/unclosed");
  const { RequestFailure } = await import("../src/ports");

  const asked: string[] = [];
  const listeners = new Set<(message: HostMessage) => void>();
  const ports = {
    host: {
      async post(message: { kind: string; sessionId: string }) {
        asked.push(message.kind);
        queueMicrotask(() => {
          useWorkspaceStore.setState({ statuses: { [message.sessionId]: "ended" } });
          for (const listener of listeners)
            listener({
              kind: "session.status",
              sessionId: message.sessionId,
              sequence: 9,
              status: "ended",
            });
        });
      },
      onMessage(listener: (message: HostMessage) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    commands: {
      async run(command: string) {
        // The lists read after a removal are no step of it.
        if (command === "workspace.retire") {
          asked.push(command);
          const code = removal();
          if (code instanceof Error) throw code;
        }
        return command === "workspace.list"
          ? { workspaces: [], commands: [] }
          : { repositories: [], leftWorktrees: [] };
      },
    },
    lists: { load: () => null, save: () => undefined },
  } as unknown as Parameters<typeof useClosesFinishedSubConversations>[0];

  /** What the server draws reads a store's first state, so the scene is written there too. */
  const set = (state: Partial<ReturnType<typeof useWorkspaceStore.getState>>) => {
    useWorkspaceStore.setState(state);
    Object.assign(useWorkspaceStore.getInitialState(), useWorkspaceStore.getState());
  };
  const draw = () => {
    effects = [];
    ref = 0;
    renderToStaticMarkup(
      createElement(() => {
        useClosesFinishedSubConversations(ports);
        return null;
      }),
    );
    for (const effect of effects) effect();
  };
  set({ workspaces: [child], statuses: { "session-child": "idle" }, selected: null, loaded: true });
  draw();
  return {
    asked,
    set,
    draw,
    open,
    refusal: (code: string) =>
      new RequestFailure("application_refused" as never, { coreCode: code } as never),
    failure: (code: string) => new RequestFailure(code as never),
    unclosed: () => useUnclosed.getState().failures,
  };
}

/** Long enough for a chunk that is there to load; no test here waits for it on the clock alone. */
const settle = async () => {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(100);
};

const CLOSED = ["session.stop", "workspace.retire"];

const meanwhile = {
  "the person opened it": { selected: child.workspaceId },
  "a command of it runs": {
    backgrounds: {
      "session-child": {
        tasks: [{ id: "t", kind: "command" as const, description: "Tests", startedAtMs: 1 }],
      },
    },
  },
  "it works again": { statuses: { "session-child": "working" as const } },
  "its work ended anew": { workspaces: [{ ...child, doneAt: "2026-11-24T02:00:00Z" }] },
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock("react");
  vi.doUnmock(CHUNK);
});

describe("closing a finished sub-conversation by itself", () => {
  for (const chunk of ["plain", "late"] as const) {
    it(`stops and removes it when nothing changed (closing code ${chunk})`, async () => {
      const scene = await mounted(chunk);
      scene.open();
      await settle();
      expect(scene.asked).toEqual(CLOSED);
      expect(scene.unclosed()).toEqual([]);
    });

    for (const [what, change] of Object.entries(meanwhile))
      it(`touches nothing when ${what} before the closing code came (${chunk})`, async () => {
        const scene = await mounted(chunk);
        scene.set(change);
        scene.open();
        await settle();
        expect(scene.asked).toEqual([]);
        expect(scene.unclosed()).toEqual([]);
      });
  }

  it("does not remove one the person opened while its session stopped", async () => {
    const scene = await mounted("late");
    const store = await import("../src/features/workspaces/model/store");
    const stop = store.useWorkspaceStore.subscribe((state) => {
      if (state.statuses["session-child"] === "ended" && state.selected === null)
        store.useWorkspaceStore.setState({ selected: child.workspaceId });
    });
    scene.open();
    await settle();
    stop();
    expect(scene.asked).toEqual(["session.stop"]);
  });

  it("closes one it left once the person leaves it again", async () => {
    const scene = await mounted("late");
    scene.set({ selected: child.workspaceId });
    scene.open();
    await settle();
    scene.draw();
    expect(scene.asked).toEqual([]);
    scene.set({ selected: null });
    scene.draw();
    await settle();
    expect(scene.asked).toEqual(CLOSED);
  });
});

describe("a close refused while the stopped processes leave", () => {
  /** The core refuses `times` closes, because a process still works in the worktree. */
  async function refused(times: number) {
    let left = times;
    const scene = await mounted("plain", () =>
      left-- > 0 ? scene.refusal("workspace_in_use") : undefined,
    );
    await settle();
    expect(scene.asked).toEqual(["session.stop", "workspace.retire"]);
    scene.asked.length = 0;
    return scene;
  }

  it("is tried again a little later", async () => {
    const scene = await refused(1);
    await vi.advanceTimersByTimeAsync(PAST_RETRY_MS);
    expect(scene.asked).toEqual(["workspace.retire"]);
  });

  for (const [what, change] of Object.entries(meanwhile))
    it(`is not tried again when ${what}`, async () => {
      const scene = await refused(1);
      scene.set(change);
      await vi.advanceTimersByTimeAsync(PAST_RETRY_MS);
      expect(scene.asked).toEqual([]);
    });

  it("is given up after three, and the core's own list says why", async () => {
    const scene = await refused(9);
    await vi.advanceTimersByTimeAsync(PAST_RETRY_MS * 5);
    expect(scene.asked).toEqual(["workspace.retire", "workspace.retire"]);
    expect(scene.unclosed()).toEqual([]);
  });
});

describe("a close that failed before the core could say why", () => {
  it("is noted with the code when the closing code did not load", async () => {
    const scene = await mounted("cut");
    await settle();
    expect(scene.asked).toEqual([]);
    expect(scene.unclosed()).toEqual([
      { workspaceId: child.workspaceId, doneAt: DONE_AT, code: "view_unavailable" },
    ]);
  });

  it("is noted with the code when the core did not answer", async () => {
    const scene = await mounted("plain", () => scene.failure("application_unavailable"));
    // The list read after it still names the conversation.
    const { useWorkspaceStore } = await import("../src/features/workspaces/model/store");
    const kept = useWorkspaceStore.subscribe((state) => {
      if (state.workspaces.length === 0) useWorkspaceStore.setState({ workspaces: [child] });
    });
    await settle();
    kept();
    expect(scene.unclosed()).toMatchObject([{ code: "application_unavailable" }]);
  });
});
