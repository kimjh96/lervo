import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { exitWithOrphanedParent } from "../lib/test-worker-orphan-exit.mjs";

const setup = fileURLToPath(new URL("../lib/test-worker-orphan-exit.mjs", import.meta.url));

function fakeWorker(ppid = 100) {
  const target = new EventEmitter();
  target.send = () => true;
  target.ppid = ppid;
  return target;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("a forked test worker without its run", () => {
  it("exits when its IPC channel closes, or when another process adopts it", async () => {
    const closed = fakeWorker();
    const codes = [];
    exitWithOrphanedParent(closed, { intervalMs: 10, exit: (code) => codes.push(code) });
    closed.emit("disconnect");
    expect(codes).toEqual([1]);

    const adopted = fakeWorker();
    const adoptedCodes = [];
    exitWithOrphanedParent(adopted, { intervalMs: 10, exit: (code) => adoptedCodes.push(code) });
    adopted.ppid = 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(adoptedCodes[0]).toBe(1);
  });

  it("leaves a process with no IPC channel alone, as the threads pool and plain runs have", () => {
    const plain = new EventEmitter();
    plain.ppid = 100;
    expect(exitWithOrphanedParent(plain, { exit: () => expect.unreachable() })).toBe(false);
  });

  /** Every fixture process ends by itself after this, so a failed test leaves nothing behind. */
  const FIXTURE_LIFETIME_MS = 60_000;

  async function orphanAfterRunKilled(withSetup) {
    // A worker that, like a hung test, never finishes on its own, and says when it is running.
    const directory = await mkdtemp(join(tmpdir(), "lervo-orphan-exit-"));
    const worker = join(directory, "worker.mjs");
    await writeFile(
      worker,
      `${withSetup ? `await import(${JSON.stringify(setup)});\n` : ""}` +
        "process.send('ready');\nsetInterval(() => {}, 1000);\n" +
        `setTimeout(() => process.exit(0), ${FIXTURE_LIFETIME_MS}).unref();\n`,
    );
    // The run forks it and prints its PID once it runs, then waits as a Vitest run does. It ends
    // when this test's end of its input closes, so it never outlives the test.
    const run = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { fork } from "node:child_process";
         const worker = fork(${JSON.stringify(worker)}, [], { execArgv: [] });
         worker.on("message", () => console.log(worker.pid));
         process.stdin.on("end", () => process.exit(0)).resume();
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let workerPid;
    try {
      workerPid = await new Promise((resolve, reject) => {
        run.stdout.once("data", (data) => resolve(Number(String(data).trim())));
        run.once("exit", () => reject(new Error("the run exited before its worker ran")));
      });
      run.kill("SIGKILL");
      const deadline = Date.now() + 8_000;
      while (alive(workerPid) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100));
      return alive(workerPid);
    } finally {
      if (run.exitCode === null && run.signalCode === null) run.kill("SIGKILL");
      if (workerPid !== undefined && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      await rm(directory, { recursive: true, force: true });
    }
  }

  it("ends a real forked worker whose run was killed, which outlives it without the setup", async () => {
    expect(await orphanAfterRunKilled(false)).toBe(true);
    expect(await orphanAfterRunKilled(true)).toBe(false);
  }, 30_000);
});
