import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { startTerminalContextServer } from "../src/terminal-context-server.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];

// An overrun exits at once, so what the server counted within the last write's wait is written first
// (resident-context-socket.md#hook-times). The server stands in here: it keeps the options it was
// given and stops the process; the two files of counts note that they were written.
const given: { server?: ServerOptions } = {};
const written = vi.fn();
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
  startTerminalContextLanes: vi.fn(() => ({ owedTimes: () => 0 })),
}));
vi.mock("../src/terminal-context-stats.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalContextStats: vi.fn(() => ({ writeBeforeExit: () => written("stats") })),
}));
vi.mock("../src/terminal-hook-times.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalHookTimes: vi.fn(() => ({ writeBeforeExit: () => written("times") })),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-overrun-writes-"));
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

it("writes the hook times and the counts that still wait before an overrun's exit", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Started("exit");
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  expect(() => given.server?.onOverrun?.("run_limit", "tool", [])).toThrow(Started);
  expect(written.mock.calls).toEqual([["times"], ["stats"]]);
  expect(written.mock.invocationCallOrder[1]).toBeLessThan(exit.mock.invocationCallOrder[0]!);
});
