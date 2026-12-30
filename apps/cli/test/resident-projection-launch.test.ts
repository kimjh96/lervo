// The scheduling the refresh process starts with (ADR-1126).
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { projectionWorkerCall } from "../src/resident-projection-launch.js";
import { residentProjectionProcess } from "../src/resident-projection-process.js";

/** The priority macOS gives a thread of utility work. */
const UTILITY_PRIORITY = 20;
const priorityOf = (pid: string) =>
  Number(execFileSync("ps", ["-o", "pri=", "-p", pid], { encoding: "utf8" }));

afterEach(() => vi.unstubAllEnvs());

it("runs a refresh at utility priority on macOS, and changes nothing elsewhere", () => {
  const program = { command: "/bin/node", args: ["cli.js", "--projections"] };
  expect(projectionWorkerCall(program, "darwin")).toEqual({
    command: "/usr/sbin/taskpolicy",
    args: ["-a", "-c", "utility", "/bin/node", "cli.js", "--projections"],
  });
  expect(projectionWorkerCall(program, "linux")).toEqual(program);
});

it("answers a refresh through the call it really starts with", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-projection-launch-"));
  vi.stubEnv("LERVO_CLI_ENTRY", resolve(import.meta.dirname, "fixtures/projection-worker.mjs"));
  const projections = residentProjectionProcess(() => undefined);
  try {
    const health = join(directory, "health");
    await projections.refresh(health, new Date(), new AbortController().signal);
    const pid = await readFile(health, "utf8");
    // What the system gives it, not what it was asked for: a command of the owner's shell has 31.
    // One look can meet a moment the system lent it more.
    if (process.platform === "darwin")
      await vi.waitFor(() => expect(priorityOf(pid)).toBeLessThanOrEqual(UTILITY_PRIORITY));
    projections.stop();
    // The signal reaches the refresh itself, not a program in front of it.
    await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow());
  } finally {
    projections.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
