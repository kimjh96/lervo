import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  linkSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireLock } from "../src/workforce-lock.js";

/** Each runs once, just before the lock file is moved aside or a file is linked into its place. */
const beforeRemoval = vi.hoisted(() => ({ run: null as (() => void) | null }));
const beforeLink = vi.hoisted(() => ({ run: null as (() => void) | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...paths: Parameters<typeof actual.rename>) => {
      const run = beforeRemoval.run;
      beforeRemoval.run = null;
      run?.();
      return actual.rename(...paths);
    },
    link: async (...paths: Parameters<typeof actual.link>) => {
      // Only a link that has a file to give: a look for one left aside finds nothing here.
      if (existsSync(paths[0])) {
        const run = beforeLink.run;
        beforeLink.run = null;
        run?.();
      }
      return actual.link(...paths);
    },
  };
});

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
  beforeRemoval.run = null;
  beforeLink.run = null;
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
    (error: unknown) => error as Error & { code: string; remedy?: string },
  );
  expect(failure).toMatchObject({ code });
  expect(readFileSync(path, "utf8")).toBe(before);
  return failure!;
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

  it("is recovered at once when its holder died before it cleared the second name", async () => {
    leave(file({ heldBy: "kernel" }));
    linkSync(path, `${path}.next`);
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

it("refuses a lock path that is a link, and leaves what it points to", async () => {
  const target = resolve(root, "user-owned.txt");
  writeFileSync(target, file({ heldBy: "kernel" }));
  symlinkSync(target, path);
  await stays("workforce_state_invalid");
  expect(existsSync(target)).toBe(true);
});

describe("a lock file an earlier version left", () => {
  it("is recovered when its process has ended", async () => {
    leave(file({ pid: endedPid() }));
    await takes();
  });

  it.each([
    ["is empty", () => "", "a process it does not name"],
    ["names a live process", () => file({}), `held by process ${process.pid}.`],
    [
      "names another host, whose processes cannot be seen here",
      () => file({ hostname: "old.local", pid: endedPid() }),
      "on old.local",
    ],
  ])("stays and is reported with its holder and next step when it %s", async (_, text, named) => {
    leave(text());
    const { message, remedy } = await stays("workforce_lock_left");
    expect(remedy).toBe(message);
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
  const leftovers = [
    ["this version left", () => file({ heldBy: "kernel" })],
    ["an earlier version left", () => file({ pid: endedPid() })],
  ] as const;
  /** An earlier version clears the leftover and takes the lock, as it does: by name. */
  const earlierTakes = () => {
    rmSync(path);
    writeFileSync(path, file({ createdAt: NOW.toISOString() }), { flag: "wx", mode: 0o600 });
  };

  it.each(leftovers)(
    "is put back untouched when an earlier version took it after a file %s was judged",
    async (_, leftover) => {
      leave(leftover());
      let taken = "";
      beforeRemoval.run = () => {
        earlierTakes();
        taken = readFileSync(path, "utf8");
      };
      await expect(acquireLock(path, NOW)).rejects.toMatchObject({ code: "workforce_busy" });
      expect(taken).not.toBe("");
      expect(readFileSync(path, "utf8")).toBe(taken);
      expect(readdirSync(root).sort()).toEqual(["scheduler.lock", "scheduler.lock.sqlite"]);
      // Its holder lets it go by name, and the lock is free.
      rmSync(path);
      await takes();
    },
  );

  it("is never written over by a file that is put back", async () => {
    leave(file({ heldBy: "kernel" }));
    beforeRemoval.run = earlierTakes;
    const newer = file({ createdAt: NOW.toISOString(), hostname: "the-newer-one.local" });
    beforeLink.run = () => writeFileSync(path, newer, { flag: "wx", mode: 0o600 });
    await expect(acquireLock(path, NOW)).rejects.toMatchObject({ code: "workforce_busy" });
    expect(readFileSync(path, "utf8")).toBe(newer);
    expect(readdirSync(root).sort()).toEqual(["scheduler.lock", "scheduler.lock.sqlite"]);
  });

  it.each(leftovers)("may let a file %s go after it was judged", async (_, leftover) => {
    leave(leftover());
    beforeRemoval.run = () => rmSync(path);
    await takes();
    expect(beforeRemoval.run).toBeNull();
  });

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
