import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { holdProcessPresence } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

/**
 * A free slot with a live waiter ahead: the admission database holds a waiter row registered
 * before any other, whose presence is this test process. Releasing the presence is its departure.
 */
async function freeSlotWithWaiterAhead(): Promise<{ path: string; depart: () => void }> {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-full-cycle-hold-"));
  directories.push(path);
  // Creates the schema.
  const first = await acquireFullCycleAdmission({
    repositoryRoot: "/schema",
    directory: path,
    signal: new AbortController().signal,
  });
  await first.release();
  const presence = holdProcessPresence();
  await presence.ready;
  expect(presence.issue()).toBeNull();
  const db = new DatabaseSync(resolve(path, "full-cycle-admission.sqlite"));
  db.prepare("INSERT INTO waiters VALUES(?,?,?,?,?)").run("ahead", process.pid, "x", 0, Date.now());
  db.prepare("INSERT INTO admission_presence VALUES(?,?)").run("ahead", presence.token);
  db.close();
  return { path, depart: () => presence.release() };
}

/** A process whose only work is to wait for the admission, as `lervo upgrade --apply` does. */
function waitInChild(path: string, deadlineMilliseconds: number) {
  const hooks = resolve(
    import.meta.dirname,
    "../../event-store-sqlite/test/support/register-workspace-source.mjs",
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      hooks,
      "--input-type=module",
      "-e",
      `const { acquireFullCycleAdmission } = await import("@lervo/repository-knowledge-runtime");
       try {
         const held = await acquireFullCycleAdmission({
           repositoryRoot: "/behind",
           directory: process.argv[1],
           signal: AbortSignal.timeout(Number(process.argv[2])),
           priority: "upgrade",
           onWait: () => process.stdout.write("waiting\\n"),
         });
         process.stdout.write("admitted\\n");
         await held.release();
       } catch (error) {
         process.stdout.write(String(error?.code) + "\\n");
       }`,
      path,
      String(deadlineMilliseconds),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let output = "";
  const saw = (line: string) =>
    new Promise<void>((resolveSaw, reject) => {
      const check = () => {
        if (output.split("\n").includes(line)) resolveSaw();
      };
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        check();
      });
      check();
      child.once("exit", (code) =>
        output.split("\n").includes(line)
          ? resolveSaw()
          : reject(new Error(`The waiter exited with ${String(code)} before "${line}": ${output}`)),
      );
    });
  const exited = new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  return { child, saw, exited };
}

it(
  "keeps a waiter's process alive behind a live waiter on a free slot until it is admitted",
  { timeout: 60_000 },
  async () => {
    const { path, depart } = await freeSlotWithWaiterAhead();
    const waiter = waitInChild(path, 30_000);
    try {
      await waiter.saw("waiting");
      // Nothing else keeps the child's event loop busy: an unheld wait ends the process here.
      await new Promise((settle) => setTimeout(settle, 1_000));
      expect(waiter.child.exitCode).toBeNull();
      depart();
      await waiter.saw("admitted");
      expect(await waiter.exited).toBe(0);
    } finally {
      depart();
      waiter.child.kill("SIGKILL");
    }
  },
);

it(
  "ends a held wait behind a waiter that never leaves at its deadline, with its code",
  { timeout: 60_000 },
  async () => {
    const { path, depart } = await freeSlotWithWaiterAhead();
    const started = Date.now();
    const waiter = waitInChild(path, 2_000);
    try {
      await waiter.saw("knowledge_cancelled");
      expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
      expect(await waiter.exited).toBe(0);
    } finally {
      depart();
      waiter.child.kill("SIGKILL");
    }
  },
);
