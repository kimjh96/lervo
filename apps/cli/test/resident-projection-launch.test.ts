// The scheduling the refresh process starts with (ADR-1126).
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { projectionWorkerCall } from "../src/resident-projection-launch.js";
import { residentProjectionProcess } from "../src/resident-projection-process.js";

afterEach(() => vi.unstubAllEnvs());

it("leaves the background band on macOS and yields there, and changes nothing elsewhere", () => {
  const program = { command: "/bin/node", args: ["cli.js", "--projections"] };
  expect(projectionWorkerCall(program, "darwin")).toEqual({
    command: "/usr/sbin/taskpolicy",
    args: ["-a", "/usr/bin/nice", "-n", "19", "/bin/node", "cli.js", "--projections"],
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
    const nice = Number(execFileSync("ps", ["-o", "nice=", "-p", pid], { encoding: "utf8" }));
    const own = Number(
      execFileSync("ps", ["-o", "nice=", "-p", `${process.pid}`], { encoding: "utf8" }),
    );
    expect(nice).toBe(process.platform === "darwin" ? Math.min(20, own + 19) : own);
    projections.stop();
    // The signal reaches the refresh itself, not a program in front of it.
    await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow());
  } finally {
    projections.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
