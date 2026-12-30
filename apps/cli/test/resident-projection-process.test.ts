import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { residentCycleFailure } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SLOW_PROJECTION_MILLISECONDS } from "../src/slow-projection-watch.js";
import {
  residentProjectionProcess,
  type ResidentProjectionProcess,
} from "../src/resident-projection-process.js";

const WORKER = resolve(import.meta.dirname, "fixtures/projection-worker.mjs");
const started: ChildProcess[] = [];
const start = () => {
  const child = spawn(process.execPath, [WORKER], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  started.push(child);
  return child;
};
const onSlow = vi.fn();
const never = new AbortController().signal;
const now = new Date("2026-12-29T00:00:00.000Z");
let directory: string;
let projections: ResidentProjectionProcess;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-projections-"));
  projections = residentProjectionProcess(onSlow, start);
});
afterEach(async () => {
  projections.stop();
  for (const child of started.splice(0)) child.kill("SIGKILL");
  await rm(directory, { recursive: true, force: true });
});

/** Holds this process's event loop, as a starved step of a cycle holds the resident's. */
function hold(milliseconds: number, until: () => boolean = () => false): boolean {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const end = performance.now() + milliseconds;
  while (performance.now() < end) {
    if (until()) return true;
    Atomics.wait(cell, 0, 0, 20);
  }
  return until();
}

it("refreshes while the resident's own loop is held (pli_6f743315)", async () => {
  // Started before the loop is held, as the resident's is by its first refresh.
  await projections.refresh(join(directory, "first"), now, never);
  const health = join(directory, "health");
  const refreshed = projections.refresh(health, now, never);
  // The request leaves with this turn of the loop; then nothing here runs until the hold ends.
  await new Promise((resolve) => setImmediate(resolve));
  expect(hold(20_000, () => existsSync(health))).toBe(true);
  await refreshed;
});

it("serves every repository from one process, and starts another after it ended", async () => {
  const [a, b, c] = ["a", "b", "c"].map((name) => join(directory, name)) as [
    string,
    string,
    string,
  ];
  await Promise.all([projections.refresh(a, now, never), projections.refresh(b, now, never)]);
  expect(readFileSync(a, "utf8")).toBe(readFileSync(b, "utf8"));
  expect(started).toHaveLength(1);
  const ended = await projections
    .refresh(join(directory, "ends"), now, never)
    .catch((error: unknown) => error);
  expect(residentCycleFailure(ended, directory)).toEqual({
    code: "health_refresh_process_ended",
    detail: "The process that refreshes health ended: exit 3.",
  });
  await projections.refresh(c, now, never);
  expect(started).toHaveLength(2);
});

it("gives the failure as the resident's log line reads it", async () => {
  const failure = await projections
    .refresh(join(directory, "fails"), now, never)
    .catch((error: unknown) => error);
  expect(residentCycleFailure(failure, directory)).toEqual({
    code: "git_ignored_paths_unavailable",
    detail: "Git ignored paths are unavailable.",
  });
  const uncoded = await projections
    .refresh(join(directory, "uncoded"), now, never)
    .catch((error: unknown) => error);
  expect(residentCycleFailure(uncoded, directory)).toEqual({
    code: "unclassified_failure",
    detail: "Error ERR_SQLITE_ERROR 5 in readHealth",
  });
});

it("fails each refresh whose process cannot start, and says which way", async () => {
  vi.stubEnv("LERVO_CLI_ENTRY", undefined);
  await expect(
    residentProjectionProcess(onSlow).refresh(directory, now, never),
  ).rejects.toMatchObject({
    code: "health_refresh_entry_unknown",
  });
  vi.unstubAllEnvs();
  const missing = residentProjectionProcess(onSlow, () =>
    spawn(join(directory, "no-such-program"), [], { stdio: ["ignore", "ignore", "ignore", "ipc"] }),
  );
  const unstarted = await missing.refresh(directory, now, never).catch((error: unknown) => error);
  expect(residentCycleFailure(unstarted, directory)).toEqual({
    code: "health_refresh_process_unstarted",
    detail: "Lervo could not start the process that refreshes health: ENOENT.",
  });
});

it("lets a stopping resident go at once, and ends the process with the host", async () => {
  const resident = new AbortController();
  const refreshed = projections.refresh(join(directory, "silent"), now, resident.signal);
  resident.abort();
  await expect(refreshed).rejects.toMatchObject({ code: "health_refresh_stopped" });
  // Another repository of the same host still refreshes; the process ends with the host.
  await projections.refresh(join(directory, "other"), now, never);
  // Also when the process stands still and answers no signal that it could handle.
  started[0]!.kill("SIGSTOP");
  const ended = once(started[0]!, "exit");
  projections.stop();
  await ended;
  await expect(projections.refresh(directory, now, never)).rejects.toMatchObject({
    code: "health_refresh_stopped",
  });
  expect(started).toHaveLength(1);
});

it("names the refresh that holds the process, also after its resident stopped (ADR-1110)", async () => {
  const channel = Object.assign(new EventEmitter(), { pid: 1, connected: true, send: vi.fn() });
  const line = residentProjectionProcess(onSlow, () => channel as unknown as ChildProcess);
  vi.useFakeTimers();
  try {
    onSlow.mockClear();
    const resident = new AbortController();
    const stopping = line.refresh("/held", now, resident.signal).catch(() => "stopped");
    const answered = line.refresh("/behind", now, never);
    resident.abort();
    expect(await stopping).toBe("stopped");
    vi.advanceTimersByTime(SLOW_PROJECTION_MILLISECONDS);
    expect(onSlow.mock.calls).toEqual([[expect.objectContaining({ root: "/held", waiting: 1 })]]);
    channel.emit("message", { id: 1, ok: true });
    channel.emit("message", { id: 2, ok: true });
    await answered;
    // A lost process leaves nothing to report either.
    const lost = line.refresh("/lost", now, never).catch((error: unknown) => error);
    channel.emit("exit", null, "SIGKILL");
    expect(await lost).toMatchObject({ code: "health_refresh_process_ended" });
    vi.advanceTimersByTime(10 * SLOW_PROJECTION_MILLISECONDS);
    expect(onSlow).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
