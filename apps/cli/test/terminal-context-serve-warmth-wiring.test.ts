import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";
import type { startTerminalContextServer } from "../src/terminal-context-server.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];

// Orin (#1928): the serve process must hand its server a run that feeds the server's warmth, or the
// server keeps warming a checkout no hook asked for, and it must start that warmth, or nothing warms
// at all (pli_173fbe89). The server and its warmth stand in here: the server keeps the options it
// was given and stops the process; the warmth keeps what it was told.
const given: { server?: ServerOptions } = {};
const served = vi.fn();
const beforeRequest = vi.fn(async () => true);
const start = vi.fn(async () => undefined);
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
  terminalContextWarmth: vi.fn(() => ({ beforeRequest, served, start, stop: vi.fn() })),
}));
vi.mock("../src/terminal-context-served-hook.js", () => ({
  runServedTerminalHook: vi.fn(async () => ({ stdout: "{}\n", stderr: "", exitCode: 0 })),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");
const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");
const { startTerminalContextServer: startServer } =
  await import("../src/terminal-context-server.js");
const { terminalContextWarmth } = await import("../src/terminal-context-warmth.js");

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

it("hands its server an admission that waits on its warmth and a run that tells it each checkout served", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  const admit = given.server?.admit;
  const run = given.server?.run;
  expect(admit).toBeDefined();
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
  await admit!();
  expect(beforeRequest).toHaveBeenCalledTimes(1);
  await run!(stop);
  expect(served.mock.calls).toEqual([["/stopped"]]);
  expect(runServedTerminalHook).toHaveBeenCalledTimes(1);
});

it("starts its warmth once the server listens, and lets it see the server busy only then", async () => {
  let listen = () => undefined as void;
  const ready = new Promise<void>((resolve) => {
    listen = resolve;
  });
  const server = { ready, busy: vi.fn(() => true), releaseSocket: vi.fn(), finish: vi.fn() };
  delete given.server;
  vi.mocked(startServer).mockImplementationOnce((options: ServerOptions) => {
    given.server = options;
    return server as unknown as ReturnType<typeof startServer>;
  });
  // The process would tell its supervisor and wait for a signal; neither reaches the test runner.
  const send = process.send;
  process.send = vi.fn(() => true);
  onTestFinished(() => {
    if (send === undefined) delete process.send;
    else process.send = send;
  });
  vi.spyOn(process, "on").mockImplementation(() => process);
  vi.spyOn(process, "once").mockImplementation(() => process);

  void serveTerminalContext(await entry());
  await vi.waitFor(() => expect(given.server).toBeDefined());
  const [warmthInput] = vi.mocked(terminalContextWarmth).mock.lastCall!;
  expect(start).not.toHaveBeenCalled();
  expect(warmthInput.busy()).toBe(false);

  listen();
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(warmthInput.busy()).toBe(true);
  expect(server.busy).toHaveBeenCalled();
});
