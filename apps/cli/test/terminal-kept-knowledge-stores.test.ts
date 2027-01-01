import type { KnowledgeStoreKeeper, KnowledgeStoreStorage } from "@lervo/project-storage";
import { beforeEach, expect, it, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";

const openedAlone = vi.hoisted(() => vi.fn());
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<typeof import("@lervo/project-storage")>()),
  openKnowledgeStoreStorage: openedAlone,
}));
const { keepHookStores, openHookKnowledgeStore } =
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
