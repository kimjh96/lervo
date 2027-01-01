// Waiters of the host's full-cycle admission: one ahead that never asks again, and one in its own process.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { holdProcessPresence } from "@lervo/project-storage";
import { afterEach, expect } from "vitest";

import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";
import { DATABASE_NAME } from "../src/full-cycle-admission-store.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

export async function admissionDirectory(): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-full-cycle-"));
  directories.push(path);
  return path;
}

/**
 * A free slot with a live waiter ahead: the admission database holds a waiter row registered
 * before any other, whose presence is this test process. Releasing the presence is its departure.
 */
export async function freeSlotWithWaiterAhead(
  onWake?: () => void,
): Promise<{ path: string; depart: () => void }> {
  const path = await admissionDirectory();
  // Creates the schema.
  const first = await acquireFullCycleAdmission({
    repositoryRoot: "/schema",
    directory: path,
    signal: new AbortController().signal,
  });
  await first.release();
  const presence = holdProcessPresence(onWake === undefined ? {} : { onWake });
  await presence.ready;
  expect(presence.issue()).toBeNull();
  const db = new DatabaseSync(resolve(path, DATABASE_NAME));
  db.prepare("INSERT INTO waiters VALUES(?,?,?,?,?)").run("ahead", process.pid, "x", 0, Date.now());
  db.prepare("INSERT INTO admission_presence VALUES(?,?)").run("ahead", presence.token);
  db.close();
  return { path, depart: () => presence.release() };
}

/** A process whose only work is to wait for the admission, as `lervo upgrade --apply` does. */
export function waitInChild(
  path: string,
  deadlineMilliseconds: number,
  as: { priority: "upgrade" | "resident"; stateDirectory?: string } = { priority: "upgrade" },
) {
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
           priority: process.argv[3],
           onWait: () => process.stdout.write("waiting\\n"),
         });
         process.stdout.write("admitted\\n");
         await held.release();
       } catch (error) {
         process.stdout.write(String(error?.code) + "\\n");
       }`,
      path,
      String(deadlineMilliseconds),
      as.priority,
    ],
    {
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        ...(as.stateDirectory === undefined
          ? {}
          : { LERVO_USER_STATE_DIRECTORY: as.stateDirectory }),
      },
    },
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
