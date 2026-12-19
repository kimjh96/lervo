import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";
import type { startTerminalContextServer } from "../src/terminal-context-server.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];

// Orin (#1928): the serve process must hand its server a run that feeds the server's warmth, or the
// server keeps warming a checkout no hook asked for. The server and its warmth stand in here: the
// server keeps the options it was given and stops the process; the warmth keeps what it was told.
const given: { server?: ServerOptions } = {};
const served = vi.fn();
const beforeRequest = vi.fn(async () => true);
class Started extends Error {}

vi.mock("../src/terminal-context-server.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextServer: vi.fn((options: ServerOptions) => {
    given.server = options;
    throw new Started("server");
  }),
}));
vi.mock("../src/terminal-context-lanes.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextLanes: vi.fn(() => ({})),
}));
vi.mock("../src/terminal-context-stats.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalContextStats: vi.fn(() => ({})),
}));
vi.mock("../src/terminal-context-warmth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalContextWarmth: vi.fn(() => ({ beforeRequest, served })),
}));
vi.mock("../src/terminal-context-served-hook.js", () => ({
  runServedTerminalHook: vi.fn(async () => ({ stdout: "{}\n", stderr: "", exitCode: 0 })),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");
const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-warmth-wiring-"));
  roots.push(root);
  await mkdir(resolve(root, "runtime"), { recursive: true });
  await writeFile(
    resolve(root, "runtime", "runtime-v2.json"),
    JSON.stringify({ contentHash: `sha256:${"a".repeat(64)}` }),
  );
  vi.spyOn(process, "chdir").mockImplementation(() => undefined);
  vi.spyOn(process, "umask").mockImplementation(() => 0);
  return resolve(root, "runtime", "entry.mjs");
}

it("hands its server a run that waits on the server's warmth and tells it each checkout served", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  const run = given.server?.run;
  expect(run).toBeDefined();
  const stop = {
    version: 1,
    kind: "stop",
    runtime: `sha256:${"a".repeat(64)}`,
    cwd: "/stopped",
    args: [],
    environment: {},
    elapsed: 0,
    input: "{}",
  } as unknown as TerminalContextRequest;
  await run!(stop);
  expect(beforeRequest).toHaveBeenCalledTimes(1);
  expect(served.mock.calls).toEqual([["/stopped"]]);
  expect(runServedTerminalHook).toHaveBeenCalledTimes(1);
});
