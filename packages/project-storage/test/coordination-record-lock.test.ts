import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { acquireSqliteFileLock } from "@lervo/sqlite-connection";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireRecordLock } from "../src/coordination-record-lock.js";
import { RepositoryCoordinationRecords } from "../src/index.js";

/** What happens to a lock between the look at it and the reading of its link. */
const beforeReadlink = vi.hoisted(() => ({ once: null as (() => Promise<void>) | null }));
vi.mock("node:fs/promises", async (original) => {
  const files = await original<typeof import("node:fs/promises")>();
  return {
    ...files,
    readlink: async (link: string) => {
      const change = beforeReadlink.once;
      beforeReadlink.once = null;
      await change?.();
      return files.readlink(link);
    },
  };
});

const HOUR_MS = 3_600_000;
/** The first process of a host runs for as long as the host, and a signal to it is not permitted. */
const OTHER_USERS_PROCESS = 1;
const RECOVERY_LOCK = "record-lock-recovery.sqlite";
const ago = (milliseconds: number) => new Date(Date.now() - milliseconds);

/** A process that is at work for as long as these tests run. */
let living: ChildProcess;
/** A process number that has ended and was this test's own, so nothing else has it. */
let endedId: number;
let locks = "";
let path = "";

beforeAll(async () => {
  living = spawn(process.execPath, [
    "-e",
    "process.stdout.write('up'); setInterval(() => {}, 1e6)",
  ]);
  await new Promise((up) => living.stdout!.once("data", up));
  endedId = spawnSync(process.execPath, ["-e", ""]).pid;
});
afterAll(() => {
  living.kill("SIGKILL");
});
beforeEach(async () => {
  locks = await mkdtemp(resolve(tmpdir(), "lervo-record-lock-"));
  path = resolve(locks, "workspaces-wks_lock00000001.lock");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  beforeReadlink.once = null;
  await rm(locks, { recursive: true, force: true });
});

const text = (fields: Record<string, unknown>) =>
  JSON.stringify({ createdAt: ago(HOUR_MS).toISOString(), ...fields });
/** A lock as this version leaves it. */
const link = (fields: Record<string, unknown>) =>
  symlink(text({ schemaVersion: 2, startedAt: ago(2 * HOUR_MS).toISOString(), ...fields }), path);
/** A lock as an earlier version leaves it. */
const earlier = async (content: string, at = ago(HOUR_MS)) => {
  await writeFile(path, content, { mode: 0o600 });
  await utimes(path, at, at);
};
const bytes = () => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path));
const taken = async () => {
  const release = await acquireRecordLock(path);
  expect(JSON.parse(readlinkSync(path))).toMatchObject({ processId: process.pid });
  await release();
  expect(existsSync(path)).toBe(false);
};
const refused = async (code: string, ...named: string[]) => {
  const before = bytes();
  const failure = await acquireRecordLock(path).then(
    () => null,
    (error: Error & { code: string }) => error,
  );
  expect(failure).toMatchObject({ code });
  for (const name of named) expect(failure!.message).toContain(name);
  expect(bytes()).toEqual(before);
};

describe("a record's lock (ADR-1001)", () => {
  it("is held by one caller at a time and leaves no file", async () => {
    const release = await acquireRecordLock(path);
    await refused("coordination_busy", `process ${process.pid}`);
    await release();
    await taken();
    expect(readdirSync(locks)).toEqual([]);
  });

  it("keeps an earlier version out, which creates a file of its own at the same path", async () => {
    const release = await acquireRecordLock(path);
    await expect(writeFile(path, "", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    await release();
  });

  it("is taken over once its holder has ended, however new it is", async () => {
    await link({ processId: endedId, createdAt: ago(0).toISOString() });
    await taken();
    expect(readdirSync(locks)).toEqual([RECOVERY_LOCK]);
  });

  it("is taken over from an earlier version whose process has ended", async () => {
    await earlier(text({ schemaVersion: 1, processId: endedId }));
    await taken();
  });

  it.each(["an hour ago", "in an hour, after the clock was set back"])(
    "is taken over when another process has its holder's number now: %s",
    async (when) => {
      await link({
        processId: living.pid,
        createdAt: ago(when === "an hour ago" ? HOUR_MS : -HOUR_MS).toISOString(),
      });
      await taken();
    },
  );

  it.each([0, HOUR_MS])("is never taken from a holder at work, %i ms on", async (heldMs) => {
    await link({
      processId: living.pid,
      startedAt: ago(0).toISOString(),
      createdAt: ago(heldMs).toISOString(),
    });
    await refused("coordination_busy", `process ${living.pid}`);
  });

  it("is never taken from a holder at work after the host's time zone moved east", async () => {
    // Answers in the farthest zone east unless it is given one, as `ps` does after such a change.
    await writeFile(
      resolve(locks, "ps"),
      '#!/bin/sh\nTZ="${TZ:-Pacific/Kiritimati}" exec /bin/ps "$@"\n',
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", `${locks}:${process.env.PATH}`);
    vi.stubEnv("TZ", undefined);
    await link({ processId: living.pid, startedAt: ago(0).toISOString() });
    await refused("coordination_busy", `process ${living.pid}`);
  });

  it("is never taken from a process of another user", async () => {
    await link({
      processId: OTHER_USERS_PROCESS,
      startedAt: ago(0).toISOString(),
      createdAt: ago(0).toISOString(),
    });
    await refused("coordination_busy", `process ${OTHER_USERS_PROCESS}`);
  });

  it("is reported with its holder, file, and next step when nothing tells whether it is at work", async () => {
    await earlier(text({ schemaVersion: 1, processId: living.pid }));
    await refused("coordination_lock_left", `process ${living.pid}`, `remove ${path}`);
    await earlier("");
    await refused("coordination_lock_left", "a process it does not name", `remove ${path}`);
    await rm(path);
    await link({ processId: living.pid });
    vi.stubEnv("PATH", locks);
    await refused("coordination_lock_left", `process ${living.pid}`, `remove ${path}`);
  });

  it("reads as held while an earlier version may still be writing it", async () => {
    await earlier("", ago(0));
    await refused("coordination_busy", "a process it does not name");
  });

  it("reads as held in the millisecond an earlier version creates it", async () => {
    const now = Date.now();
    await writeFile(path, "", { mode: 0o600 });
    await utimes(path, (now + 0.5) / 1_000, (now + 0.5) / 1_000);
    expect(lstatSync(path).mtimeMs).toBeGreaterThan(now);
    vi.spyOn(Date, "now").mockReturnValue(now);
    await refused("coordination_busy", "a process it does not name");
  });

  it("reads as held when a file takes the place of its link while it is read", async () => {
    await link({ processId: living.pid });
    beforeReadlink.once = async () => {
      await rm(path);
      await writeFile(path, "", { mode: 0o600 });
    };
    await expect(acquireRecordLock(path)).rejects.toMatchObject({ code: "coordination_busy" });
    expect(readFileSync(path, "utf8")).toBe("");
  });

  it("is judged again before it goes, so a holder that came in between keeps it", async () => {
    await link({ processId: endedId });
    const letGo = await acquireSqliteFileLock(resolve(locks, RECOVERY_LOCK));
    const late = acquireRecordLock(path).then(
      () => "taken",
      (error: { code: string }) => error.code,
    );
    await new Promise((later) => setTimeout(later, 200));
    await rm(path);
    await link({ processId: living.pid, createdAt: ago(0).toISOString() });
    const held = bytes();
    letGo();
    expect(await late).toBe("coordination_busy");
    expect(bytes()).toEqual(held);
  });

  it("reads as held while another recovery does not end", async () => {
    await link({ processId: endedId });
    const letGo = await acquireSqliteFileLock(resolve(locks, RECOVERY_LOCK));
    try {
      await refused("coordination_busy");
    } finally {
      letGo();
    }
  });

  it("goes to one of many that find it left behind at once", async () => {
    await link({ processId: endedId });
    const releases = (
      await Promise.allSettled(Array.from({ length: 12 }, () => acquireRecordLock(path)))
    ).filter((result) => result.status === "fulfilled");
    expect(releases).toHaveLength(1);
  });
});

describe("a record whose writer crashed", () => {
  const RECORD = "wks_lock00000001";
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("changes again, and what the crash left of it goes", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-record-crash-"));
    roots.push(root);
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_01234567" }));
    await promisify(execFile)("git", ["-C", root, "init"]);
    const store = await RepositoryCoordinationRecords.open(root);
    const of = { collection: "workspaces", recordId: RECORD } as const;
    const crash = async () => {
      await symlink(
        text({ schemaVersion: 2, processId: endedId }),
        resolve(store.home.locks, `workspaces-${RECORD}.lock`),
      );
      for (const left of ["tmp", "event.tmp"])
        await writeFile(resolve(store.home.workspaces, `.${RECORD}.json.${left}`), "{");
    };

    await crash();
    const first = await store.write({ ...of, value: { to: "first" }, expectedContentHash: null });
    expect(readdirSync(store.home.workspaces)).toEqual([`${RECORD}.json`]);

    // The process ended after the event was visible and before the record was.
    await crash();
    await store.write({
      collection: "events",
      recordId: "evt_lock00000001",
      value: { to: "second" },
      expectedContentHash: null,
    });
    const second = await store.writeTransition({
      ...of,
      value: { to: "second" },
      expectedContentHash: first.contentHash,
      eventId: "evt_lock00000002",
      event: { to: "second" },
    });
    expect(await store.read("workspaces", RECORD)).toEqual(second);
    expect(readdirSync(store.home.workspaces)).toEqual([`${RECORD}.json`]);

    await crash();
    await store.remove({ ...of, expectedContentHash: second.contentHash });
    expect(readdirSync(store.home.workspaces)).toEqual([]);
    expect(readdirSync(store.home.locks)).toEqual([RECOVERY_LOCK]);
  });
});
