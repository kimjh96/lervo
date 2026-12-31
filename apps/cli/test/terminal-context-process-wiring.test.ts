// Both places that start a process that answers hooks start it in the band of ADR-1157: the
// follower that supervises the server, and the server that runs the lanes.
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { startTerminalContextLanes } from "../src/terminal-context-lanes.js";

type LaneOptions = Parameters<typeof startTerminalContextLanes>[0];

const startProcess = vi.hoisted(() => vi.fn());
const given: { lanes?: LaneOptions } = {};
class Started extends Error {}

vi.mock("../src/terminal-context-process.js", () => ({
  startTerminalContextProcess: startProcess,
}));
vi.mock("../src/terminal-context-lanes.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextLanes: vi.fn((options: LaneOptions) => {
    given.lanes = options;
    throw new Started("lanes");
  }),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");
const { superviseTerminalContextServer } = await import("../src/terminal-context-supervisor.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  startProcess.mockReset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function storeWithRuntime() {
  const store = await mkdtemp(resolve(tmpdir(), "lervo-context-wiring-"));
  roots.push(store);
  const directory = "a".repeat(16);
  const contentHash = `sha256:${"a".repeat(64)}`;
  await mkdir(resolve(store, directory));
  await writeFile(resolve(store, directory, "runtime-v2.json"), JSON.stringify({ contentHash }));
  await writeFile(
    resolve(store, "current.json"),
    JSON.stringify({ schemaVersion: 1, contentHash, directory }),
  );
  return { store, entry: resolve(store, directory, "runtime-v2.mjs") };
}

it("supervises a server it started that way", async () => {
  const { store, entry } = await storeWithRuntime();
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    kill: () => child.emit("close", 0),
  }) as unknown as ChildProcess;
  startProcess.mockReturnValue(child);
  const supervisor = superviseTerminalContextServer({ store, supports: async () => true });
  await supervisor.ensure();
  expect(startProcess).toHaveBeenCalledTimes(1);
  expect(startProcess).toHaveBeenCalledWith(
    { entry, lane: null },
    { store, environment: expect.objectContaining({ PATH: process.env.PATH }) },
  );
  await supervisor.stop();
});

it("runs lanes it started that way", async () => {
  const { store, entry } = await storeWithRuntime();
  vi.spyOn(process, "chdir").mockImplementation(() => undefined);
  vi.spyOn(process, "umask").mockImplementation(() => 0);
  await expect(serveTerminalContext(entry)).rejects.toBeInstanceOf(Started);
  given.lanes!.start(3);
  expect(startProcess).toHaveBeenCalledTimes(1);
  expect(startProcess).toHaveBeenCalledWith(
    { entry, lane: 3 },
    { store, environment: expect.objectContaining({ PATH: process.env.PATH }) },
  );
});
