import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireLock } from "../src/workforce-lock.js";

const NOW = new Date("2026-12-26T03:00:00.000Z");
const HOUR_AGO = new Date(NOW.getTime() - 3_600_000);
let root = "";
let path = "";
let holder: ChildProcess | undefined;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-workforce-lock-"));
  path = resolve(root, "scheduler.lock");
});
afterEach(async () => {
  holder?.kill("SIGKILL");
  holder = undefined;
  await rm(root, { recursive: true, force: true });
});

const file = (fields: Record<string, unknown>) =>
  `${JSON.stringify({ schemaVersion: 1, pid: process.pid, hostname: hostname(), createdAt: HOUR_AGO.toISOString(), ...fields })}\n`;
const leave = (content: string, at = HOUR_AGO) => {
  writeFileSync(path, content, { mode: 0o600 });
  utimesSync(path, at, at);
};
/** A process number that has ended and is this test's own, so nothing else has it. */
const endedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const takes = async () => {
  const release = await acquireLock(path, NOW);
  await release();
  expect(existsSync(path)).toBe(false);
};
const stays = async (code: string) => {
  const before = readFileSync(path, "utf8");
  const failure = await acquireLock(path, NOW).then(
    () => null,
    (error: unknown) => error as Error & { code: string },
  );
  expect(failure).toMatchObject({ code });
  expect(readFileSync(path, "utf8")).toBe(before);
  return failure!.message;
};

describe("a lock file its holder left", () => {
  it.each([
    ["names a process number another live process has now", {}],
    ["names a host name this host no longer has", { hostname: "an-earlier-name.local" }],
    ["was written this moment", { createdAt: NOW.toISOString() }],
  ])("is recovered at once when it %s", async (_, fields) => {
    leave(file({ heldBy: "kernel", ...fields }));
    await takes();
  });

  it("is never left empty: it appears whole, and a half-written one is redone", async () => {
    writeFileSync(`${path}.next`, "", { mode: 0o600 });
    const release = await acquireLock(path, NOW);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      schemaVersion: 1,
      pid: process.pid,
      hostname: hostname(),
      createdAt: NOW.toISOString(),
      heldBy: "kernel",
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await release();
    expect(readdirSync(root)).toEqual(["scheduler.lock.sqlite"]);
  });
});

describe("a lock file an earlier version left", () => {
  it("is recovered when its process has ended", async () => {
    leave(file({ pid: endedPid() }));
    await takes();
  });

  it.each([
    ["is empty", () => "", "a process it does not name"],
    ["names a live process", () => file({}), `process ${process.pid} on ${hostname()}`],
    [
      "names another host, whose processes cannot be seen here",
      () => file({ hostname: "old.local", pid: endedPid() }),
      "on old.local",
    ],
  ])("stays and is reported with its holder and next step when it %s", async (_, text, named) => {
    leave(text());
    const message = await stays("workforce_lock_left");
    expect(message).toContain(named);
    expect(message).toContain(HOUR_AGO.toISOString());
    expect(message).toContain(`remove ${path} and try again`);
    // The next step it names works.
    rmSync(path);
    await takes();
  });

  it.each([
    ["empty", () => ""],
    ["of an ended process", () => file({ pid: endedPid(), createdAt: NOW.toISOString() })],
  ])("reads as held while it is new and %s", async (_, text) => {
    leave(text(), NOW);
    await stays("workforce_busy");
  });
});

describe("a lock a live holder has", () => {
  it("is never taken from another process, and is free the moment that process dies", async () => {
    leave(file({ heldBy: "kernel", pid: endedPid() }));
    holder = spawn(process.execPath, [
      "--no-warnings",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const database = new DatabaseSync(${JSON.stringify(`${path}.sqlite`)});
       database.exec("BEGIN IMMEDIATE");
       process.stdout.write("held\\n");
       setInterval(() => {}, 1_000);`,
    ]);
    await new Promise((ready) => holder!.stdout!.once("data", ready));
    // The holder stays held however often this process asks.
    await stays("workforce_busy");
    await stays("workforce_busy");
    const ended = new Promise((done) => holder!.once("exit", done));
    holder.kill("SIGKILL");
    await ended;
    await takes();
  });

  it("is never taken within its own process", async () => {
    const release = await acquireLock(path, NOW);
    await stays("workforce_busy");
    await release();
    await takes();
  });
});
