import type { AttentionReadResult } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { bindAttention } from "../src/features/connection/model/attention";
import { useConnectionStore } from "../src/features/connection/model/store";
import type { ApplicationCommands, ConnectionState, HostIdentity } from "../src/ports";

const clear: AttentionReadResult = { items: [], unread: [] };
const problem: AttentionReadResult = {
  items: [
    {
      id: "a",
      code: "git_index_lock_stale",
      path: ".git/index.lock",
      name: null,
      command: null,
      reason: null,
    },
  ],
  unread: [],
};
const shown = () => useConnectionStore.getState().attention;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The bound model with each source in the test's hands, and each read answered by it. */
function bound(options: { hostVersion?: string; commands?: readonly string[] } = {}) {
  const tell: {
    project?: (id: string | null) => void;
    advertised?: (commands: readonly string[] | null) => void;
    state?: (state: ConnectionState) => void;
    look?: () => void;
  } = {};
  const reads: {
    projectId: unknown;
    answer: (result: AttentionReadResult) => void;
    fail: (failure: unknown) => void;
  }[] = [];
  const client = {
    connection: "connected" as ConnectionState,
    onState: (listener: (state: ConnectionState) => void) => {
      tell.state = (state) => {
        client.connection = state;
        listener(state);
      };
      return () => undefined;
    },
  };
  const unbind = bindAttention({
    client,
    replacement: {
      identity: { hostVersion: options.hostVersion ?? "99.0.0" } as HostIdentity,
    },
    commands: {
      run: (_: string, arguments_: { projectId: string }) =>
        new Promise((answer, fail) => {
          reads.push({ projectId: arguments_.projectId, answer, fail });
        }),
    } as unknown as ApplicationCommands,
    advertised: (changed) => {
      tell.advertised = changed;
      changed(null);
      return () => undefined;
    },
    project: (changed) => {
      tell.project = changed;
      changed("prj_a");
      return () => undefined;
    },
    watch: (check) => {
      tell.look = check;
      return () => undefined;
    },
  });
  const list = () => tell.advertised?.(options.commands ?? ["attention.read"]);
  return { tell, reads, unbind, list };
}

describe("reading what only a person can solve", () => {
  beforeEach(() => useConnectionStore.setState({ attention: null }));

  it("reads once the lists loaded, and not again with each list", async () => {
    const { reads, list } = bound();
    expect(reads).toHaveLength(0);
    list();
    list();
    expect(reads.map((read) => read.projectId)).toEqual(["prj_a"]);
    reads[0]?.answer(problem);
    await settled();
    expect(shown()).toEqual(problem);
  });

  it("lets a solved problem leave at the next look", async () => {
    const { tell, reads, list } = bound();
    list();
    reads[0]?.answer(problem);
    await settled();
    tell.look?.();
    expect(shown()).toEqual(problem);
    reads[1]?.answer(clear);
    await settled();
    expect(shown()).toEqual(clear);
  });

  it("never shows one project's problem under another, however late its answer comes", async () => {
    const { tell, reads, list } = bound();
    list();
    reads[0]?.answer(problem);
    await settled();
    tell.look?.();
    tell.project?.("prj_b");
    expect(shown()).toBeNull();
    reads[2]?.answer(clear);
    reads[1]?.answer(problem);
    await settled();
    expect(reads[2]?.projectId).toBe("prj_b");
    expect(shown()).toEqual(clear);
  });

  it("drops an answer still on its way when nothing is read for the next project", async () => {
    const { tell, reads, list } = bound();
    list();
    tell.project?.(null);
    reads[0]?.answer(problem);
    await settled();
    expect(shown()).toBeNull();

    tell.project?.("prj_b");
    tell.state?.("reconnecting");
    tell.project?.("prj_c");
    reads[1]?.answer(problem);
    await settled();
    expect(reads).toHaveLength(2);
    expect(shown()).toBeNull();
  });

  it("keeps a failed read as not known, and never as nothing", async () => {
    const { reads, list } = bound();
    list();
    reads[0]?.fail(new Error("?"));
    await settled();
    expect(shown()?.items).toEqual([]);
    expect(shown()?.unread).toHaveLength(1);
  });

  it("leaves an ended connection to its own line and reads again on the next one", async () => {
    const { tell, reads, list } = bound();
    list();
    reads[0]?.answer(problem);
    await settled();
    tell.look?.();
    tell.state?.("reconnecting");
    reads[1]?.fail(new Error("ended"));
    await settled();
    expect(shown()).toEqual(problem);
    tell.state?.("connected");
    tell.look?.();
    expect(reads).toHaveLength(2);
    list();
    expect(reads).toHaveLength(3);
  });

  it("never asks a core or a session host that does not know the request", () => {
    const olderCore = bound({ commands: ["work.read"] });
    olderCore.list();
    const olderHost = bound({ hostVersion: "0.27.12" });
    olderHost.list();
    expect([...olderCore.reads, ...olderHost.reads]).toEqual([]);
    expect(shown()).toBeNull();
  });

  it("changes nothing once unbound", async () => {
    const { reads, list, unbind } = bound();
    list();
    unbind();
    reads[0]?.answer(problem);
    await settled();
    expect(shown()).toBeNull();
  });
});
