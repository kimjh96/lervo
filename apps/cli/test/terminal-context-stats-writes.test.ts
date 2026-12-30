// How often the context server writes its counts, and what an exit keeps of them.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  TERMINAL_CONTEXT_STATS_FILE,
  terminalContextStats,
} from "../src/terminal-context-stats.js";

const landed = vi.hoisted(() => ({ writes: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    rename: async (from: string, to: string) => {
      await original.rename(from, to);
      landed.writes += 1;
    },
  };
});

/** How long a count waits for the write that carries it (resident-context-socket.md). */
const WRITE_WAIT = 10_000;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-stats-writes-"));
  landed.writes = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

const statsIn = () => terminalContextStats(`sha256:${"a".repeat(64)}`, 3, root);
const served = async () =>
  JSON.parse(await readFile(resolve(root, TERMINAL_CONTEXT_STATS_FILE), "utf8")).served;

/** Who may read the file, as its permission bits. */
const mode = async () => (await stat(resolve(root, TERMINAL_CONTEXT_STATS_FILE))).mode & 0o777;

it("writes the hooks of one wait together, and nothing while none comes", async () => {
  const stats = statsIn();
  for (let second = 0; second < 10; second += 1) {
    stats.outcome("served", { kind: "tool", launcher: "host", lane: 1 });
    stats.answered("tool", 50);
    vi.advanceTimersByTime(WRITE_WAIT / 10);
  }
  while (landed.writes < 1) await new Promise((done) => setImmediate(done));
  expect(await served()).toBe(10);
  vi.advanceTimersByTime(WRITE_WAIT * 3);
  await stats.flush();
  expect(landed.writes).toBe(1);
});

it("keeps the hooks still waiting when the server stops, and when it must exit at once", async () => {
  const stats = statsIn();
  stats.outcome("served", { kind: "tool", launcher: "host", lane: 1 });
  await stats.flush();
  expect(await served()).toBe(1);
  expect(await mode()).toBe(0o600);
  stats.outcome("served", { kind: "stop", launcher: "host", lane: 1 });
  stats.writeBeforeExit();
  expect(await served()).toBe(2);
  expect(await mode()).toBe(0o600);
});
