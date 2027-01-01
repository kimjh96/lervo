import { fstatSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KnowledgeStoreKeeper, KnowledgeStoreStorage } from "@lervo/project-storage";
import { recordedJudgmentAsk } from "@lervo/repository-knowledge-runtime";
import { beforeEach, expect, it, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";

const openedAlone = vi.hoisted(() => vi.fn());
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<typeof import("@lervo/project-storage")>()),
  openKnowledgeStoreStorage: openedAlone,
}));
const { keepHookStores, openHookKnowledgeStore, withKeptHookStores } =
  await import("../src/terminal-kept-knowledge-stores.js");
/** The hook is a stand-in that opens the store twice, once after it has waited. */
vi.mock("../src/terminal-context-served-hook.js", () => ({
  runServedTerminalHook: vi.fn(async ({ cwd }: TerminalContextRequest) => {
    await openHookKnowledgeStore(cwd);
    await new Promise((done) => setImmediate(done));
    await openHookKnowledgeStore(cwd, { busyTimeoutMs: 7 });
    return { stdout: "{}\n", stderr: "", exitCode: 0 };
  }),
}));
const { servedTerminalContextRun, servedTerminalContextWarmRunner } =
  await import("../src/terminal-context-serve.js");

const store = {} as KnowledgeStoreStorage;
const keeper = () => {
  const open = vi.fn<KnowledgeStoreKeeper["open"]>(() => Promise.resolve(store));
  const kept = keepHookStores();
  return { open, stores: { ...kept, knowledge: { ...kept.knowledge, open } } };
};
const request = (kind: string, cwd: string) =>
  ({
    kind,
    cwd,
    args: [],
    environment: {},
    elapsed: 0,
    input: "{}",
  }) as unknown as TerminalContextRequest;

beforeEach(() => openedAlone.mockReset().mockResolvedValue(store));

it("opens every store of a served hook through the keeper of its process", async () => {
  const [server, lane] = [keeper(), keeper()];
  const warmth = { served: vi.fn(), beforeRequest: vi.fn() };
  const { run } = servedTerminalContextWarmRunner("/store", warmth as never, server.stores);
  await Promise.all([
    run(request("tool", "/a")),
    servedTerminalContextRun("/store", lane.stores)(request("stop", "/b")),
  ]);
  expect(server.open.mock.calls).toEqual([
    ["/a", {}],
    ["/a", { busyTimeoutMs: 7 }],
  ]);
  expect(lane.open.mock.calls).toEqual([
    ["/b", {}],
    ["/b", { busyTimeoutMs: 7 }],
  ]);
  expect(openedAlone).not.toHaveBeenCalled();
});

it("opens a store of its own for a hook that runs in its own process", async () => {
  expect(await openHookKnowledgeStore("/a", { busyTimeoutMs: 7 })).toBe(store);
  expect(openedAlone.mock.calls).toEqual([["/a", { busyTimeoutMs: 7 }]]);
});

it("holds the log of judgment calls open from one hook to the next, until the process ends", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-kept-hook-stores-"));
  const stores = keepHookStores();
  const held = vi.spyOn(stores.logs, "hold");
  const ask = (id: string) =>
    withKeptHookStores(stores, () =>
      recordedJudgmentAsk({
        root,
        ask: async () => ({ status: "failed", reason: "call_failed" }),
        call: {
          source: "line_check",
          provider: "claude",
          model: null,
          sessionDigest: id,
          turnKey: null,
          wordsEnd: null,
        },
        now: () => new Date(),
      })({ stage: "judge" } as never),
    );
  try {
    await ask("session-1");
    await ask("session-2");
    const descriptors = held.mock.results.map(
      ({ value }) => (value as { descriptor: number }).descriptor,
    );
    expect(descriptors).toHaveLength(4);
    expect(new Set(descriptors).size).toBe(1);
    expect(fstatSync(descriptors[0]!).isFile()).toBe(true);
    await stores.close();
    expect(() => fstatSync(descriptors[0]!)).toThrow("EBADF");
  } finally {
    await stores.close();
    await rm(root, { recursive: true });
  }
});

it("holds the sessions' state open from one hook to the next, until the process ends", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-kept-hook-stores-"));
  const stores = keepHookStores();
  const held = vi.spyOn(stores.records, "hold");
  try {
    await withKeptHookStores(stores, () =>
      writeTerminalKnowledgeSession(
        root,
        "claude",
        "session-1",
        EMPTY_TERMINAL_KNOWLEDGE_SESSION,
        new Date(),
      ),
    );
    await withKeptHookStores(stores, () =>
      readTerminalKnowledgeSession(root, "claude", "session-1"),
    );
    const [first, second] = held.mock.results.map(
      ({ value }) => value as ReturnType<typeof stores.records.hold>,
    );
    expect(second).toBe(first);
    const { connection } = first!;
    expect(connection.prepare("SELECT 1 AS one").get()).toEqual({ one: 1 });
    await stores.close();
    expect(() => connection.prepare("SELECT 1")).toThrow("database is not open");
  } finally {
    await stores.close();
    await rm(root, { recursive: true });
  }
});
