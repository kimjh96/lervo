import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readTerminalHookTimes,
  TERMINAL_HOOK_TIMES_DIRECTORY,
} from "../src/terminal-hook-times-file.js";
import { terminalHookTimes } from "../src/terminal-hook-times.js";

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

const NOON = Date.parse("2026-12-17T12:00:00Z");
const DAY = "2026-12-17";
/** How long an answer waits for the write that carries it (resident-context-socket.md#hook-times). */
const WRITE_WAIT = 10_000;

/** Lets the file system work go on, which the faked timers do not hold, until `writes` landed. */
async function untilLanded(writes: number): Promise<void> {
  while (landed.writes < writes) await new Promise((done) => setImmediate(done));
}

const roots: string[] = [];
beforeEach(() => {
  landed.writes = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-hook-times-writes-"));
  roots.push(root);
  return resolve(root, TERMINAL_HOOK_TIMES_DIRECTORY);
}

const answersIn = async (times: string) =>
  ((await readTerminalHookTimes(times, DAY)).answered.tool ?? []).reduce((sum, n) => sum + n, 0);

describe("how often a server writes its hook times", () => {
  it("writes the answers of one wait together, the wait starting at the first of them", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 7);
    for (let second = 0; second < 10; second += 1) {
      writer.answered("tool", 50);
      writer.untimed();
      vi.advanceTimersByTime(WRITE_WAIT / 10);
    }
    await untilLanded(1);
    expect(await answersIn(times)).toBe(10);
    expect((await readTerminalHookTimes(times, DAY)).untimed).toBe(10);

    // With nothing new, no write follows; the next answer starts its own wait.
    vi.advanceTimersByTime(WRITE_WAIT * 3);
    writer.answered("tool", 50);
    vi.advanceTimersByTime(WRITE_WAIT - 1);
    expect(await answersIn(times)).toBe(10);
    vi.advanceTimersByTime(1);
    await untilLanded(2);
    expect(await answersIn(times)).toBe(11);
    await writer.flush();
    expect(landed.writes).toBe(2);
  });

  it("writes the answers still waiting at once when the server stops", async () => {
    const times = await directory();
    const writer = terminalHookTimes(times, () => NOON, 7);
    writer.answered("tool", 50);
    writer.answered("tool", 50);
    await writer.flush();
    expect(await answersIn(times)).toBe(2);
    vi.advanceTimersByTime(WRITE_WAIT);
    await writer.flush();
    expect(landed.writes).toBe(1);
  });
});
