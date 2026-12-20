import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { TerminalContextRunBlocked } from "../src/terminal-context-serving.js";
import type { startTerminalContextServer } from "../src/terminal-context-server.js";
import type { TerminalContextWarmth } from "../src/terminal-context-warmth.js";

type ServerOptions = Parameters<typeof startTerminalContextServer>[0];

// A server that warms takes its run only with the admission that waits for warming. The server
// stands in here: it keeps the options the serve process gave it and stops the process; the
// warmth is still warming.
const given: { server?: ServerOptions } = {};
const warmth: TerminalContextWarmth = {
  served: vi.fn(),
  written: vi.fn(async () => undefined),
  beforeRequest: vi.fn(async () => false),
  start: vi.fn(async () => undefined),
  stop: vi.fn(),
};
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
vi.mock("../src/terminal-context-warmth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  terminalContextWarmth: vi.fn(() => warmth),
}));

const { serveTerminalContext } = await import("../src/terminal-context-serve.js");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An installed runtime's entry beside its manifest, in a store the process does not enter. */
async function entry() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-admission-"));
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

it("gives the server its run with an admission that refuses a hook while warming still runs", async () => {
  await expect(serveTerminalContext(await entry())).rejects.toBeInstanceOf(Started);
  const options = given.server!;
  expect(options.run).toBeTypeOf("function");
  const refused = options.admit?.();
  await expect(refused).rejects.toBeInstanceOf(TerminalContextRunBlocked);
  await expect(refused).rejects.toMatchObject({ running: ["warming"] });
  expect(warmth.beforeRequest).toHaveBeenCalledTimes(1);
});
