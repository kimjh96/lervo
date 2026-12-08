import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

// ADR-0784: the serve process and each of its lanes hand their runner the per-kind run limit, so a
// served Stop gets the launcher's answer wait and every other hook keeps the shorter one. The
// server and the lane stand in here: each records the limit it was given and stops the process.
const given: { server?: (kind: string) => number; lane?: (kind: string) => number } = {};
class Started extends Error {}

vi.mock("../src/terminal-context-server.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextServer: vi.fn((options: { runLimitMs: (kind: string) => number }) => {
    given.server = options.runLimitMs;
    throw new Started("server");
  }),
}));
vi.mock("../src/terminal-context-lane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serveTerminalContextLane: vi.fn(
    (options: { runner: { runLimitMs: (kind: string) => number } }) => {
      given.lane = options.runner.runLimitMs;
      throw new Started("lane");
    },
  ),
}));
vi.mock("../src/terminal-context-lanes.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextLanes: vi.fn(() => ({})),
}));

const { serveTerminalContext, serveTerminalContextLaneProcess } =
  await import("../src/terminal-context-serve.js");
const { TERMINAL_CONTEXT_RUN_LIMIT_MS, TERMINAL_STOP_RUN_LIMIT_MS } =
  await import("../src/terminal-hook-budget.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-run-limit-"));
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

it("gives the server a Stop's run limit and the prompt's for every other hook", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  expect(given.server?.("stop")).toBe(TERMINAL_STOP_RUN_LIMIT_MS);
  expect(given.server?.("prompt")).toBe(TERMINAL_CONTEXT_RUN_LIMIT_MS);
});

it("gives each lane a Stop's run limit and the prompt's for every other hook", async () => {
  // A lane needs its server's channel; the test process may have none.
  const channel = process as { send?: unknown };
  const send = channel.send;
  channel.send = () => true;
  try {
    await expect(serveTerminalContextLaneProcess(await entry(), 2)).rejects.toBeInstanceOf(Started);
  } finally {
    channel.send = send;
  }
  expect(given.lane?.("stop")).toBe(TERMINAL_STOP_RUN_LIMIT_MS);
  expect(given.lane?.("prompt")).toBe(TERMINAL_CONTEXT_RUN_LIMIT_MS);
});
