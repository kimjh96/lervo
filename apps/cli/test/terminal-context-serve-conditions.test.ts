import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { startTerminalContextLanes } from "../src/terminal-context-lanes.js";
import type { startTerminalContextServer } from "../src/terminal-context-server.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];
type LaneOptions = Parameters<typeof startTerminalContextLanes>[0];

// The serve process joins its server and its lanes: a tool hook's answer is counted with the hooks
// both of them held beside it, whichever of them answered it. The two stand in here, and the count
// keeps what it was handed.
const given: { server?: ServerOptions; lanes?: LaneOptions } = {};
const answered = vi.fn();
const held = { server: false, lanes: [] as number[] };

vi.mock("../src/terminal-context-server.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextServer: vi.fn((options: ServerOptions) => {
    given.server = options;
    return { ready: new Promise(() => undefined), busy: () => held.server };
  }),
}));
vi.mock("../src/terminal-context-lanes.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startTerminalContextLanes: vi.fn((options: LaneOptions) => {
    given.lanes = options;
    return { held: () => held.lanes };
  }),
}));
vi.mock("../src/terminal-context-stats.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalContextStats: vi.fn(() => ({ answered: vi.fn() })),
}));
vi.mock("../src/terminal-hook-times.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalHookTimes: vi.fn(() => ({ answered, untimed: vi.fn() })),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-conditions-"));
  roots.push(root);
  await mkdir(resolve(root, "runtime"), { recursive: true });
  await writeFile(
    resolve(root, "runtime", "runtime-v2.json"),
    JSON.stringify({ contentHash: `sha256:${"a".repeat(64)}` }),
  );
  vi.spyOn(process, "chdir").mockImplementation(() => undefined);
  vi.spyOn(process, "umask").mockImplementation(() => 0);
  vi.spyOn(process, "on").mockImplementation(() => process);
  vi.spyOn(process, "once").mockImplementation(() => process);
  return resolve(root, "runtime", "entry.mjs");
}

const stages = {
  handler: "knowledge",
  runMicroseconds: 20_000,
  cpuMicroseconds: 9_000,
  namedMicroseconds: 15_000,
  steps: { rules: [1, 15_000, 8_000] },
} as const;

it("counts a tool answer with the hooks the server and its lanes held beside it, and no other kind", async () => {
  void serveTerminalContext(await entry());
  await vi.waitFor(() => expect(given.server).toBeDefined());
  const { server, lanes } = given;

  held.server = true;
  server!.onTaken!();
  held.lanes = [2];
  lanes!.onTaken!(2);
  held.lanes = [2, 3];
  lanes!.onTaken!(3);
  // The server's next hook runs beside lane 3 alone.
  held.lanes = [3];
  server!.onTaken!();

  server!.onTimed!("tool", 90, 40, 20, stages);
  lanes!.onMessage!(2, {
    type: "timed",
    kind: "tool",
    milliseconds: 80,
    clientMilliseconds: 30,
    runMilliseconds: 10,
    stages: { ...stages, handler: "claim" },
  });
  lanes!.onMessage!(4, { type: "timed", kind: "tool", milliseconds: 70 });
  server!.onTimed!("stop", 60);
  const load = expect.stringMatching(/^(\d-\d|4\+)$/u) as unknown;
  expect(answered.mock.calls).toEqual([
    ["tool", 90, 40, 20, { load, beside: "1" }, stages],
    ["tool", 80, 30, 10, { load, beside: "2" }, { ...stages, handler: "claim" }],
    ["tool", 70, undefined, undefined, { load, beside: "unknown" }, undefined],
    ["stop", 60, undefined, undefined, undefined, undefined],
  ]);
});
