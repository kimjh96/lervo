import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { TerminalContextLaneSlot } from "../src/terminal-context-holding.js";
import type { startTerminalContextServer } from "../src/terminal-context-server.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];

// ADR-0816: the serve process hands each busy decline the server reports to its stats as it came,
// every slot and the time of the decline. The server stands in here: it keeps the options it was
// given and stops the process; the stats keep each decline they were handed.
const given: { server?: ServerOptions } = {};
const busyDecline = vi.fn();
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
  terminalContextStats: vi.fn(() => ({ busyDecline })),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-busy-decline-"));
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

it("hands the stats every slot of a busy decline, the server's own first, and its time", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  const options = given.server;
  expect(options?.now).toBe(Date.now);
  const slots: TerminalContextLaneSlot[] = [
    {
      lane: 1,
      state: "holding",
      holding: { kind: "prompt", heldMilliseconds: 900, phase: "records", work: ["claim_record"] },
    },
    { lane: 2, state: "loading" },
  ];
  // A time far from the clock: the stats keep the decline's, not when they were told.
  const at = 1_700_000_000_000;
  options?.onBusyDecline?.("stop", slots, at);
  expect(busyDecline.mock.calls).toEqual([["stop", slots, at]]);
});
