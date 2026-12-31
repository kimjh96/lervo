import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { TERMINAL_CONTEXT_SERVER_READY } from "../src/terminal-context-request.js";

// A process that answers hooks ends when the one that started it is gone, also when that one died
// while it was still starting: its channel says so once, before anything here listens. The server
// and the lane stand in; what is checked is that each is asked to finish and the process then exits.
const finish = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../src/terminal-context-server.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextServer: vi.fn(() => ({
    ready: Promise.resolve(),
    busy: () => false,
    releaseSocket: () => undefined,
    finish,
  })),
}));
vi.mock("../src/terminal-context-lane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serveTerminalContextLane: vi.fn(() => ({ finish })),
}));
vi.mock("../src/terminal-context-lanes.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextLanes: vi.fn(() => ({ held: () => [], owedTimes: () => 0 })),
}));
vi.mock("../src/terminal-context-warmth.js", () => ({
  terminalContextWarmth: () => ({ start: async () => undefined, stop: () => undefined }),
}));

const { startTerminalContextServer } = await import("../src/terminal-context-server.js");
const { serveTerminalContext, serveTerminalContextLaneProcess } =
  await import("../src/terminal-context-serve.js");

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  finish.mockClear();
  vi.mocked(startTerminalContextServer).mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-orphaned-"));
  roots.push(root);
  await mkdir(resolve(root, "runtime"));
  await writeFile(
    resolve(root, "runtime", "runtime-v2.json"),
    JSON.stringify({ contentHash: `sha256:${"a".repeat(64)}` }),
  );
  return resolve(root, "runtime", "entry.mjs");
}

/**
 * The process as the code under test sees it, with a parent that lives or is gone. Everything else
 * stays the test process's own, whose channel the test runner uses and which must stay open.
 */
function processWithParent(connected: boolean) {
  const own = process;
  const told = new EventEmitter();
  const exit = vi.fn();
  const seen: Record<string, unknown> = {
    connected,
    exit,
    chdir: () => undefined,
    umask: () => 0,
    on: told.on.bind(told),
    once: told.once.bind(told),
    send: (message: { type?: unknown }, ...rest: never[]) =>
      message.type === TERMINAL_CONTEXT_SERVER_READY || own.send?.(message, ...rest),
  };
  vi.stubGlobal(
    "process",
    new Proxy(own, {
      get(target, name) {
        if (typeof name === "string" && Object.hasOwn(seen, name)) return seen[name];
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  );
  return { exit, told };
}

const starts = [
  ["server", (at: string) => serveTerminalContext(at)],
  ["lane", (at: string) => serveTerminalContextLaneProcess(at, 2)],
] as const;

it.each(starts)("ends a %s whose parent died before it listened", async (_name, start) => {
  const at = await entry();
  const { exit } = processWithParent(false);
  void start(at);
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(finish).toHaveBeenCalledTimes(1);
});

it.each(starts)("keeps a %s whose parent lives until it goes", async (_name, start) => {
  const at = await entry();
  const { exit, told } = processWithParent(true);
  void start(at);
  await vi.waitFor(() => expect(told.listenerCount("disconnect")).toBe(1));
  expect(finish).not.toHaveBeenCalled();
  told.emit("disconnect");
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(finish).toHaveBeenCalledTimes(1);
});

it.each([
  ["gone", false],
  ["alive", true],
] as const)(
  "tells the server that its parent is %s before it takes the name",
  async (_n, alive) => {
    const at = await entry();
    processWithParent(alive);
    void serveTerminalContext(at);
    await vi.waitFor(() => expect(startTerminalContextServer).toHaveBeenCalledTimes(1));
    expect(vi.mocked(startTerminalContextServer).mock.calls[0]?.[0].orphaned?.()).toBe(!alive);
  },
);
