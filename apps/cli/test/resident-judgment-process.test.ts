import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { residentCycleFailure } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  residentJudgmentProcess,
  type ResidentJudgmentProcess,
} from "../src/resident-judgment-process.js";
import { JUDGMENT_WORKER_FLAG } from "../src/resident-judgment-worker.js";
import { SLOW_REQUEST_MILLISECONDS } from "../src/slow-request-watch.js";

const WORKER = resolve(import.meta.dirname, "fixtures/judgment-worker.mjs");
const started: ChildProcess[] = [];
const start = () => {
  const child = spawn(process.execPath, [WORKER], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  started.push(child);
  return child;
};
const onFailure = vi.fn();
const onSlow = vi.fn();
let directory: string;
let judgments: ResidentJudgmentProcess;
beforeEach(async () => {
  onFailure.mockReset();
  onSlow.mockReset();
  directory = await mkdtemp(join(tmpdir(), "lervo-judgments-"));
  judgments = residentJudgmentProcess(onSlow, start);
});
afterEach(async () => {
  judgments.stop();
  for (const child of started.splice(0)) child.kill("SIGKILL");
  await rm(directory, { recursive: true, force: true });
});
const call = (name: string) => ({
  repositoryRoot: join(directory, name),
  provider: "claude" as const,
});
const judge = (name: string, signal = new AbortController().signal) =>
  judgments.judge("memory_canon", call(name), { signal, onFailure });
const failed = (pass: Promise<unknown>) =>
  pass.then(
    () => null,
    (error: unknown) => residentCycleFailure(error, directory),
  );

it("goes on with a pass while a cycle holds the resident's own loop (ADR-1147)", async () => {
  // Started before the loop is held, as the resident's is by its first pass.
  await judge("first");
  const written = join(directory, "second");
  const pass = judge("second");
  // The request leaves with this turn of the loop; then nothing here runs until the hold ends.
  await new Promise((done) => setImmediate(done));
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const end = performance.now() + 20_000;
  while (!existsSync(written) && performance.now() < end) Atomics.wait(cell, 0, 0, 20);
  expect(existsSync(written)).toBe(true);
  await pass;
});

it("serves every repository and judgment from one process, and starts another after it ended", async () => {
  const [canon, ground] = await Promise.all([
    judge("a"),
    judgments.judge("memory_ground", call("b"), {
      signal: new AbortController().signal,
      onFailure,
    }),
  ]);
  expect(canon).toEqual({ kind: "memory_canon", call: call("a") });
  expect(ground).toEqual({ kind: "memory_ground", call: call("b") });
  expect(readFileSync(join(directory, "a"), "utf8")).toBe(
    readFileSync(join(directory, "b"), "utf8"),
  );
  expect(started).toHaveLength(1);
  expect(await failed(judge("ends"))).toEqual({
    code: "resident_judgment_process_ended",
    detail: "The process that judges beside the cycles ended: exit 3.",
  });
  await judge("c");
  expect(started).toHaveLength(2);
});

it("tells a failure that did not end the pass apart from one that did", async () => {
  expect(await judge("unkept")).toMatchObject({ kind: "memory_canon" });
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(residentCycleFailure(onFailure.mock.calls[0]![0], directory)).toEqual({
    code: "agent_memory_step_unkept",
    detail: "It was not kept.",
  });
  expect(await failed(judge("fails"))).toEqual({
    code: "agent_memory_unreadable",
    detail: "It is unreadable.",
  });
  expect(onFailure).toHaveBeenCalledTimes(1);
});

it("says which way a process could not start", async () => {
  const signal = new AbortController().signal;
  vi.stubEnv("LERVO_CLI_ENTRY", undefined);
  expect(
    await failed(
      residentJudgmentProcess(onSlow).judge("memory_canon", call("a"), { signal, onFailure }),
    ),
  ).toMatchObject({ code: "resident_judgment_entry_unknown" });
  vi.unstubAllEnvs();
  const missing = residentJudgmentProcess(onSlow, () =>
    spawn(join(directory, "no-such-program"), [], { stdio: ["ignore", "ignore", "ignore", "ipc"] }),
  );
  expect(await failed(missing.judge("memory_canon", call("a"), { signal, onFailure }))).toEqual({
    code: "resident_judgment_process_unstarted",
    detail: "Lervo could not start the process that judges beside the cycles: ENOENT.",
  });
});

it("starts this CLI's own worker with the flag it serves under", async () => {
  vi.stubEnv("LERVO_CLI_ENTRY", WORKER);
  const own = residentJudgmentProcess(onSlow);
  try {
    const { signal } = new AbortController();
    expect(await own.judge("memory_canon", call("arguments"), { signal, onFailure })).toEqual([
      "knowledge",
      "worker",
      JUDGMENT_WORKER_FLAG,
    ]);
  } finally {
    own.stop();
    vi.unstubAllEnvs();
  }
});

it("waits for a stopped repository's pass to give way, but not for one that stands still", async () => {
  const resident = new AbortController();
  const way = judge("gives-way", resident.signal);
  await judge("other");
  resident.abort();
  expect(await way).toBeNull();
  // Another repository of the same host still gets its passes; the process ends with the host.
  await judge("later");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const silent = new AbortController();
    const pass = failed(judge("silent", silent.signal));
    silent.abort();
    vi.advanceTimersByTime(5_000);
    expect(await pass).toMatchObject({ code: "resident_judgment_stopped" });
  } finally {
    vi.useRealTimers();
  }
  started[0]!.kill("SIGSTOP");
  const ended = once(started[0]!, "exit");
  judgments.stop();
  await ended;
  expect(await failed(judge("after"))).toMatchObject({ code: "resident_judgment_stopped" });
  expect(started).toHaveLength(1);
});

it("says that a process standing still has not answered, and ends nothing (ADR-1147)", async () => {
  await judge("first");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    started[0]!.kill("SIGSTOP");
    const held = judge("held");
    const behind = judge("behind");
    vi.advanceTimersByTime(SLOW_REQUEST_MILLISECONDS - 1);
    expect(onSlow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSlow.mock.calls).toEqual([
      [
        {
          root: join(directory, "held"),
          heldMilliseconds: SLOW_REQUEST_MILLISECONDS,
          waiting: 1,
          askedMilliseconds: SLOW_REQUEST_MILLISECONDS,
        },
      ],
    ]);
    // It goes on where it stood: both passes are answered by the same process, and nothing is slow.
    started[0]!.kill("SIGCONT");
    expect(await Promise.all([held, behind])).toHaveLength(2);
    vi.advanceTimersByTime(10 * SLOW_REQUEST_MILLISECONDS);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(started).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("counts a failure that did not end the pass as no answer, and forgets a lost process", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const stays = failed(judge("reports-and-stays"));
    await vi.waitUntil(() => onFailure.mock.calls.length > 0, { timeout: 20_000 });
    vi.advanceTimersByTime(SLOW_REQUEST_MILLISECONDS);
    expect(onSlow).toHaveBeenCalledTimes(1);
    started[0]!.kill("SIGKILL");
    expect(await stays).toMatchObject({ code: "resident_judgment_process_ended" });
    vi.advanceTimersByTime(10 * SLOW_REQUEST_MILLISECONDS);
    expect(onSlow).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
